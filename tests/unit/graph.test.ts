import { describe, expect, it } from 'vitest';
import { buildGraph, type ConceptRow, type RelationshipRow } from '@/lib/graph/model';

const concept = (id: string, extra: Partial<ConceptRow> = {}): ConceptRow => ({ id, label: id, weight: 1, cluster: 'general', created_at: '2026-01-01T00:00:00Z', ...extra });
const link = (source_id: string, target_id: string, extra: Partial<RelationshipRow> = {}): RelationshipRow =>
    ({ id: `${source_id}-${target_id}`, source_id, target_id, relationship_type: 'supports', strength: 0.8, ...extra });
const groupsOf = (graph: ReturnType<typeof buildGraph>) => graph.groups.map(g => graph.nodes.filter(n => n.group === g.id).map(n => n.id).sort());

// Two tight triangles joined by one weak link, and a concept without links
const CONCEPTS = ['a', 'b', 'c', 'x', 'y', 'z', 'alone'].map(id => concept(id));
const LINKS = [link('a', 'b'), link('b', 'c'), link('c', 'a'), link('x', 'y'), link('y', 'z'), link('z', 'x'), link('a', 'x', { strength: 0.2 })];

describe('knowledge graph model', () => {
    it('groups concepts by how they are linked, although all are stored in one cluster', () => {
        const graph = buildGraph(CONCEPTS, LINKS);
        expect(groupsOf(graph)).toEqual([['a', 'b', 'c'], ['x', 'y', 'z'], ['alone']]);
        // Named after the best connected member
        expect(graph.groups.map(g => g.name)).toEqual(['a', 'x', 'Not linked yet']);
        expect(new Set(graph.groups.map(g => g.color)).size).toBe(3);
    });

    it('keeps clusters that were stored with a name', () => {
        const graph = buildGraph([concept('a', { cluster: 'alignment' }), concept('b', { cluster: 'architecture' }), concept('c')], [link('a', 'b'), link('b', 'c')]);
        expect(graph.groups.map(g => [g.name, g.size])).toEqual([['architecture', 2], ['alignment', 1]]);
    });

    it('gives the same picture for the same data, whatever order it arrives in', () => {
        const forward = buildGraph(CONCEPTS, LINKS);
        const backward = buildGraph([...CONCEPTS].reverse(), LINKS);
        expect(backward.nodes).toEqual(forward.nodes);
        expect(groupsOf(backward)).toEqual(groupsOf(forward));
    });

    it('keeps concepts and their labels from covering each other', () => {
        const many = Array.from({ length: 150 }, (_, i) => concept(`n${i}`));
        const { nodes } = buildGraph(many, many.slice(1).map((c, i) => link(c.id, `n${Math.floor(i / 4)}`)));
        let closest = Infinity;
        nodes.forEach((a, i) => nodes.slice(i + 1).forEach(b => { closest = Math.min(closest, Math.hypot(a.x - b.x, a.y - b.y) - a.radius - b.radius); }));
        expect(nodes.every(n => Number.isFinite(n.x) && Number.isFinite(n.y))).toBe(true);
        expect(closest).toBeGreaterThan(30);
    });

    it('orders concepts by age and survives missing fields, self links and unknown ends', () => {
        const graph = buildGraph(
            [concept('new', { created_at: '2026-02-01T00:00:00Z' }), { id: 'old', label: 'old' }],
            [link('new', 'new'), link('new', 'gone'), { id: 'r', source_id: 'old', target_id: 'new' }]);
        expect(graph.nodes.map(n => n.id)).toEqual(['old', 'new']);
        expect(graph.edges).toEqual([{ id: 'r', source: 'old', target: 'new', type: 'related', strength: 0.5 }]);
        expect(buildGraph([], [])).toEqual({ nodes: [], edges: [], groups: [] });
    });
});
