'use client';

import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
    Background, BackgroundVariant, Controls, EdgeLabelRenderer, Handle, MarkerType, MiniMap, Position,
    ReactFlow, ReactFlowProvider, getStraightPath, useInternalNode, useNodesState, useReactFlow,
    BaseEdge, type Edge, type EdgeProps, type Node, type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Search } from 'lucide-react';
import type { Graph, GraphNode, RelationshipType } from '@/lib/graph/model';
import { RELATIONSHIPS, RELATIONSHIP_TYPES } from '@/lib/graph/relationships';

const NODE_WIDTH = 132;

type ConceptFlowNode = Node<{ concept: GraphNode; selected: boolean; dimmed: boolean }, 'concept'>;
type LinkFlowEdge = Edge<{ type: RelationshipType; focused: boolean; dimmed: boolean }, 'link'>;

const ConceptNode = memo(function ConceptNode({ data: { concept, selected, dimmed } }: NodeProps<ConceptFlowNode>) {
    const { label, color, radius } = concept;
    const handle = { left: '50%', top: radius, opacity: 0, pointerEvents: 'none' as const };
    return (
        <div title={label} style={{ width: NODE_WIDTH, display: 'flex', flexDirection: 'column', alignItems: 'center', cursor: 'pointer', opacity: dimmed ? 0.18 : 1, transition: 'opacity 0.15s' }}>
            <div style={{
                width: radius * 2, height: radius * 2, borderRadius: '50%', background: color,
                // A ring in the canvas colour keeps links from touching the circle
                boxShadow: selected ? '0 0 0 3px #000, 0 0 0 5px #fff' : '0 0 0 3px #000',
            }} />
            <span style={{
                marginTop: 7, fontSize: 12, lineHeight: 1.25, fontWeight: selected ? 700 : 500, textAlign: 'center',
                color: selected ? '#fff' : 'rgba(255,255,255,0.82)', textShadow: '0 0 4px #000, 0 0 4px #000, 0 0 4px #000',
                display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere',
            }}>{label}</span>
            {/* React Flow only draws links between nodes that have handles */}
            <Handle type="target" position={Position.Top} isConnectable={false} style={handle} />
            <Handle type="source" position={Position.Top} isConnectable={false} style={handle} />
        </div>
    );
});

/** Distance from a circle's centre, in a direction, at which its circle and label are both cleared. */
function clearance({ radius, label }: GraphNode, dx: number, dy: number): number {
    const circle = radius + 5;
    if (dy <= 0) return circle;
    const halfWidth = Math.min(label.length * 3.4 + 4, NODE_WIDTH / 2);
    const bottom = radius + (label.length > 19 ? 40 : 25);
    if (Math.abs(dx) * (bottom / dy) <= halfWidth) return bottom / dy;
    const side = halfWidth / Math.abs(dx);
    return side * dy > radius ? Math.max(side, circle) : circle;
}

/** A straight line that stops short of both concepts, so its arrowhead stays visible. */
function LinkEdge({ id, source, target, data, markerEnd, style }: EdgeProps<LinkFlowEdge>) {
    const from = useInternalNode<ConceptFlowNode>(source);
    const to = useInternalNode<ConceptFlowNode>(target);
    if (!from || !to || !data) return null;

    const [a, b] = [from, to].map(node => ({
        x: node.internals.positionAbsolute.x + NODE_WIDTH / 2,
        y: node.internals.positionAbsolute.y + node.data.concept.radius,
        concept: node.data.concept,
    }));
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const [dx, dy] = [(b.x - a.x) / length, (b.y - a.y) / length];
    const [start, end] = [clearance(a.concept, dx, dy), clearance(b.concept, -dx, -dy)];
    if (!(length > start + end + 8)) return null;
    const [path, labelX, labelY] = getStraightPath({
        sourceX: a.x + dx * start, sourceY: a.y + dy * start,
        targetX: b.x - dx * end, targetY: b.y - dy * end,
    });
    const look = RELATIONSHIPS[data.type];
    return (
        <>
            <BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} />
            {data.focused && (
                <EdgeLabelRenderer>
                    <span className="nodrag nopan" style={{
                        position: 'absolute', transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`, pointerEvents: 'none',
                        padding: '1px 6px', borderRadius: 5, fontSize: 10, background: '#101014', color: 'rgba(255,255,255,0.8)', border: `1px solid ${look.color}`,
                    }}>{look.from}</span>
                </EdgeLabelRenderer>
            )}
        </>
    );
}

const nodeTypes = { concept: ConceptNode };
const edgeTypes = { link: LinkEdge };
const toFlowNode = (concept: GraphNode): ConceptFlowNode => ({
    id: concept.id, type: 'concept',
    position: { x: concept.x - NODE_WIDTH / 2, y: concept.y - concept.radius },
    data: { concept, selected: false, dimmed: false },
});

interface Props {
    graph: Graph;
    /** How many concepts to show, oldest first. */
    visibleCount: number;
    selectedId: string | null;
    onSelect: (id: string | null) => void;
}

function Canvas({ graph, visibleCount, selectedId, onSelect }: Props) {
    const { setCenter, getInternalNode, getZoom } = useReactFlow<ConceptFlowNode, LinkFlowEdge>();
    const [positioned, setPositioned, onNodesChange] = useNodesState<ConceptFlowNode>(graph.nodes.map(toFlowNode));
    const [hoveredId, setHoveredId] = useState<string | null>(null);
    const [hiddenTypes, setHiddenTypes] = useState<ReadonlySet<RelationshipType>>(new Set());
    const [query, setQuery] = useState('');
    const [searching, setSearching] = useState(false);
    const searchRef = useRef<HTMLDivElement>(null);

    useEffect(() => { setPositioned(graph.nodes.map(toFlowNode)); }, [graph, setPositioned]);

    const visible = useMemo(() => new Set(graph.nodes.slice(0, visibleCount).map(n => n.id)), [graph, visibleCount]);
    const links = useMemo(() => graph.edges.filter(e => visible.has(e.source) && visible.has(e.target) && !hiddenTypes.has(e.type)),
        [graph, visible, hiddenTypes]);

    const focusId = hoveredId ?? selectedId;
    const focused = useMemo(() => {
        if (!focusId || !visible.has(focusId)) return null;
        return new Set([focusId, ...links.flatMap(e => e.source === focusId ? [e.target] : e.target === focusId ? [e.source] : [])]);
    }, [focusId, visible, links]);

    const nodes = useMemo(() => positioned.map(node => ({
        ...node,
        hidden: !visible.has(node.id),
        ariaLabel: `${node.data.concept.label}, ${node.data.concept.degree} links`,
        data: { ...node.data, selected: node.id === selectedId, dimmed: !!focused && !focused.has(node.id) },
    })), [positioned, visible, selectedId, focused]);

    const edges = useMemo(() => links.map((link): LinkFlowEdge => {
        const { color, dash } = RELATIONSHIPS[link.type];
        const isFocused = link.source === focusId || link.target === focusId;
        const dimmed = !!focused && !isFocused;
        return {
            id: link.id, source: link.source, target: link.target, type: 'link', focusable: false,
            data: { type: link.type, focused: isFocused, dimmed },
            style: { stroke: color, strokeDasharray: dash, strokeWidth: 1 + link.strength * 1.5, opacity: dimmed ? 0.1 : isFocused ? 1 : 0.65 },
            markerEnd: { type: MarkerType.ArrowClosed, color, width: 14, height: 14 },
        };
    }), [links, focusId, focused]);

    // Bring the selected concept into view, once the detail panel has finished opening
    useEffect(() => {
        if (!selectedId) return;
        const timer = setTimeout(() => {
            const node = getInternalNode(selectedId);
            if (!node) return;
            const { x, y } = node.internals.positionAbsolute;
            setCenter(x + NODE_WIDTH / 2, y + node.data.concept.radius, { zoom: Math.max(getZoom(), 0.9), duration: 400 });
        }, 320);
        return () => clearTimeout(timer);
    }, [selectedId, getInternalNode, getZoom, setCenter]);

    const matches = useMemo(() => {
        const text = query.trim().toLowerCase();
        return graph.nodes.filter(n => visible.has(n.id) && n.label.toLowerCase().includes(text))
            .sort((a, b) => b.degree - a.degree || a.label.localeCompare(b.label));
    }, [graph, visible, query]);
    const choose = (id: string) => { onSelect(id); setSearching(false); setQuery(''); };

    const presentTypes = RELATIONSHIP_TYPES.filter(type => graph.edges.some(e => e.type === type));
    const panel = { background: 'rgba(11,11,13,0.92)', border: '1px solid var(--border-mid)' };

    return (
        <div className="w-full h-full flex flex-col">
            {/* One row of controls above the canvas, so nothing covers the graph */}
            <div className="flex items-center gap-2 px-4 py-2 flex-wrap shrink-0 relative z-10" style={{ borderBottom: '1px solid var(--border)' }}>
                <div ref={searchRef} className="relative w-60"
                    onBlur={e => { if (!searchRef.current?.contains(e.relatedTarget)) setSearching(false); }}>
                    <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
                    <input value={query} onFocus={() => setSearching(true)}
                        onChange={e => { setQuery(e.target.value); setSearching(true); }}
                        onKeyDown={e => {
                            if (e.key === 'Enter' && matches[0]) choose(matches[0].id);
                            if (e.key === 'Escape') setSearching(false);
                        }}
                        aria-label="Find a concept" placeholder="Find a concept"
                        className="w-full pl-8 pr-3 py-1.5 rounded-lg text-xs outline-none"
                        style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border-mid)', color: 'var(--text-primary)' }} />
                    {searching && (
                        <ul className="absolute left-0 right-0 top-full mt-1 rounded-lg overflow-y-auto py-1" style={{ ...panel, background: '#101014', maxHeight: 280 }}>
                            {matches.length === 0 && <li className="px-3 py-2 text-xs" style={{ color: 'var(--text-muted)' }}>No concept matches</li>}
                            {matches.map(n => (
                                <li key={n.id}>
                                    <button onClick={() => choose(n.id)} className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-left hover:bg-white/5 focus:bg-white/5">
                                        <span className="w-2 h-2 rounded-full shrink-0" style={{ background: n.color }} />
                                        <span className="flex-1 truncate" style={{ color: 'var(--text-primary)' }}>{n.label}</span>
                                        <span style={{ color: 'var(--text-muted)' }}>{n.degree} {n.degree === 1 ? 'link' : 'links'}</span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
                {presentTypes.map(type => {
                    const { label, color, dash } = RELATIONSHIPS[type];
                    const on = !hiddenTypes.has(type);
                    return (
                        <button key={type} aria-pressed={on} title={`${on ? 'Hide' : 'Show'} these links`}
                            onClick={() => setHiddenTypes(prev => { const next = new Set(prev); if (!next.delete(type)) next.add(type); return next; })}
                            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs transition-opacity"
                            style={{ border: '1px solid var(--border-mid)', color: 'var(--text-secondary)', opacity: on ? 1 : 0.4, textDecoration: on ? 'none' : 'line-through' }}>
                            <svg width="20" height="6" aria-hidden="true"><line x1="0" y1="3" x2="20" y2="3" stroke={color} strokeWidth="2" strokeDasharray={dash} /></svg>
                            {label}
                        </button>
                    );
                })}
            </div>

            <div className="flex-1 min-h-0 relative">
                <ReactFlow
                    nodes={nodes}
                    edges={edges}
                    onNodesChange={onNodesChange}
                    onNodeClick={(_, node) => onSelect(node.id)}
                    onPaneClick={() => onSelect(null)}
                    onNodeMouseEnter={(_, node) => setHoveredId(node.id)}
                    onNodeMouseLeave={() => setHoveredId(null)}
                    nodeTypes={nodeTypes}
                    edgeTypes={edgeTypes}
                    nodesConnectable={false}
                    deleteKeyCode={null}
                    fitView
                    fitViewOptions={{ padding: 0.12, maxZoom: 1.2 }}
                    minZoom={0.15}
                    maxZoom={2.5}
                    colorMode="dark"
                    style={{ background: 'var(--bg-primary)' }}
                    proOptions={{ hideAttribution: true }}
                >
                    <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="rgba(255,255,255,0.05)" />
                    <Controls showInteractive={false} position="bottom-right" />
                    {graph.nodes.length > 40 && (
                        <MiniMap position="top-right" pannable zoomable style={panel} maskColor="rgba(0,0,0,0.6)"
                            nodeColor={node => (node as ConceptFlowNode).data.concept.color} />
                    )}
                </ReactFlow>

                <div className="hidden sm:block absolute left-4 bottom-4 p-3 rounded-xl text-xs pointer-events-none" style={panel}>
                    <p className="font-semibold mb-2" style={{ color: 'var(--text-secondary)' }}>Topics</p>
                    <ul className="space-y-1.5">
                        {graph.groups.slice(0, 7).map(group => (
                            <li key={group.id} className="flex items-center gap-2" style={{ color: 'var(--text-secondary)' }}>
                                <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: group.color }} />
                                <span className="truncate max-w-[170px]">{group.name}</span>
                                <span style={{ color: 'var(--text-muted)' }}>{group.size}</span>
                            </li>
                        ))}
                        {graph.groups.length > 7 && <li style={{ color: 'var(--text-muted)' }}>and {graph.groups.length - 7} smaller ones</li>}
                    </ul>
                </div>
            </div>
        </div>
    );
}

export default function KnowledgeGraph(props: Props) {
    return <ReactFlowProvider><Canvas {...props} /></ReactFlowProvider>;
}
