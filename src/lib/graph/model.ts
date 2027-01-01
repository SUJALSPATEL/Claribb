import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from 'd3-force';
import type { ConceptRelationship } from '@/types';

export type RelationshipType = ConceptRelationship['relationship_type'];

export interface ConceptRow {
    id: string;
    label: string;
    weight?: number | null;
    cluster?: string | null;
    created_at?: string | null;
}

export interface RelationshipRow {
    id: string;
    source_id: string;
    target_id: string;
    relationship_type?: RelationshipType | null;
    strength?: number | null;
}

export interface GraphNode {
    id: string;
    label: string;
    /** How many times the concept has come up. */
    weight: number;
    /** How many links it has. */
    degree: number;
    createdAt: string;
    group: string;
    color: string;
    /** Circle radius, and the position of its centre. */
    radius: number;
    x: number;
    y: number;
}

export interface GraphEdge {
    id: string;
    source: string;
    target: string;
    type: RelationshipType;
    strength: number;
}

export interface GraphGroup {
    id: string;
    name: string;
    color: string;
    size: number;
}

export interface Graph {
    /** Oldest first. */
    nodes: GraphNode[];
    edges: GraphEdge[];
    /** Largest first. */
    groups: GraphGroup[];
}

/** Distinguishable from each other with colour-blind vision, and readable on the black canvas. */
const GROUP_COLORS = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b'];
const OTHER_COLOR = '#8a8a93';
const UNLINKED = 'unlinked';

/** The cluster every extracted concept is stored with, which says nothing about it. */
const isNamedCluster = (cluster?: string | null): cluster is string => !!cluster && cluster !== 'general';

/**
 * Finds groups of concepts that are linked more to each other than to the rest, by merging
 * whichever two groups improve modularity most until no merge does. Concepts stored with a
 * cluster of their own keep it. The result depends only on the data.
 */
function findGroups(concepts: ConceptRow[], edges: GraphEdge[]): Map<string, string> {
    const groupOf = new Map(concepts.map(c => [c.id, isNamedCluster(c.cluster) ? `cluster:${c.cluster}` : c.id]));
    const total = edges.reduce((sum, e) => sum + e.strength, 0);

    while (total > 0) {
        const between = new Map<string, { a: string; b: string; strength: number }>();
        const strengthOf = new Map<string, number>();
        for (const edge of edges) {
            const [a, b] = [groupOf.get(edge.source)!, groupOf.get(edge.target)!].sort();
            strengthOf.set(a, (strengthOf.get(a) ?? 0) + edge.strength);
            strengthOf.set(b, (strengthOf.get(b) ?? 0) + edge.strength);
            if (a === b || (a.startsWith('cluster:') && b.startsWith('cluster:'))) continue;
            const pair = between.get(`${a}|${b}`) ?? { a, b, strength: 0 };
            pair.strength += edge.strength;
            between.set(`${a}|${b}`, pair);
        }

        let best: { a: string; b: string } | null = null;
        let bestGain = 1e-9;
        for (const { a, b, strength } of between.values()) {
            const gain = strength / total - (strengthOf.get(a)! * strengthOf.get(b)!) / (2 * total * total);
            if (gain > bestGain) [best, bestGain] = [{ a, b }, gain];
        }
        if (!best) break;

        const [keep, merge] = best.b.startsWith('cluster:') ? [best.b, best.a] : [best.a, best.b];
        for (const [id, group] of groupOf) if (group === merge) groupOf.set(id, keep);
    }
    return groupOf;
}

function layOut(nodes: GraphNode[], edges: GraphEdge[], groups: GraphGroup[]) {
    // Groups start around a circle and are pulled there gently, so they stay apart
    const spread = groups.length > 1 ? 90 + 26 * Math.sqrt(nodes.length) : 0;
    const anchors = new Map(groups.map((group, i) => {
        const angle = (i / groups.length) * 2 * Math.PI - Math.PI / 2;
        return [group.id, { x: Math.cos(angle) * spread * 1.5, y: Math.sin(angle) * spread }];
    }));
    nodes.forEach((node, i) => {
        const anchor = anchors.get(node.group)!;
        node.x = anchor.x + Math.cos(i * 2.4) * 10 * Math.sqrt(i + 1);
        node.y = anchor.y + Math.sin(i * 2.4) * 10 * Math.sqrt(i + 1);
    });

    forceSimulation(nodes)
        .force('link', forceLink<GraphNode, { source: string; target: string }>(edges.map(({ source, target }) => ({ source, target })))
            .id(node => node.id).distance(135).strength(0.35))
        .force('charge', forceManyBody().strength(-420).distanceMax(600))
        // Leaves room for the label below each circle
        .force('collide', forceCollide<GraphNode>(node => node.radius + 40).iterations(2))
        .force('x', forceX<GraphNode>(node => anchors.get(node.group)!.x).strength(0.07))
        .force('y', forceY<GraphNode>(node => anchors.get(node.group)!.y).strength(0.09))
        .stop()
        .tick(300);
}

/** Turns stored concepts and relationships into a grouped, coloured and positioned graph. */
export function buildGraph(concepts: ConceptRow[], relationships: RelationshipRow[]): Graph {
    const known = new Set(concepts.map(c => c.id));
    const edges = relationships
        .filter(r => known.has(r.source_id) && known.has(r.target_id) && r.source_id !== r.target_id)
        .map((r): GraphEdge => ({
            id: r.id, source: r.source_id, target: r.target_id,
            type: r.relationship_type ?? 'related',
            strength: Math.min(Math.max(r.strength ?? 0.5, 0.1), 1),
        }));

    const degree = new Map<string, number>();
    for (const { source, target } of edges) {
        for (const id of [source, target]) degree.set(id, (degree.get(id) ?? 0) + 1);
    }

    const groupOf = findGroups(concepts, edges);
    const nodes = concepts.map((concept): GraphNode => {
        const links = degree.get(concept.id) ?? 0;
        const weight = concept.weight ?? 1;
        return {
            id: concept.id, label: concept.label, weight, degree: links,
            createdAt: concept.created_at ?? new Date(0).toISOString(),
            group: links === 0 && !isNamedCluster(concept.cluster) ? UNLINKED : groupOf.get(concept.id)!,
            color: OTHER_COLOR,
            radius: Math.min(11 + 3 * Math.sqrt(links) + 2 * Math.sqrt(weight), 32),
            x: 0, y: 0,
        };
    }).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.label.localeCompare(b.label));

    const members = new Map<string, GraphNode[]>();
    for (const node of nodes) members.set(node.group, [...(members.get(node.group) ?? []), node]);
    const groups = [...members].map(([id, list]): GraphGroup => {
        // A group without a stored name is called after its best connected concept
        const hub = [...list].sort((a, b) => b.degree - a.degree || b.weight - a.weight || a.label.localeCompare(b.label))[0];
        const name = id === UNLINKED ? 'Not linked yet' : id.startsWith('cluster:') ? id.slice(8) : hub.label;
        return { id, name, color: OTHER_COLOR, size: list.length };
    }).sort((a, b) => Number(a.id === UNLINKED) - Number(b.id === UNLINKED) || b.size - a.size || a.name.localeCompare(b.name));

    groups.filter(g => g.id !== UNLINKED).slice(0, GROUP_COLORS.length).forEach((group, i) => { group.color = GROUP_COLORS[i]; });
    const colorOf = new Map(groups.map(g => [g.id, g.color]));
    for (const node of nodes) node.color = colorOf.get(node.group)!;

    layOut(nodes, edges, groups);
    return { nodes, edges, groups };
}
