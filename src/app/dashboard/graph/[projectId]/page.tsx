'use client';

import { useState, useEffect, useCallback, use, useMemo, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { motion, AnimatePresence } from 'framer-motion';
import {
    ArrowLeft, Network, RefreshCw, Brain, Loader2,
    X, Layers, Database, Link2, BookOpen, ChevronRight,
    TrendingUp, Clock, Play, Pause, SkipBack
} from 'lucide-react';
import KnowledgeGraph from '@/components/graph/KnowledgeGraph';
import { buildGraph, type Graph } from '@/lib/graph/model';
import { RELATIONSHIPS } from '@/lib/graph/relationships';

interface Props {
    params: Promise<{ projectId: string }>;
}

interface ConceptDetail {
    memories: Array<{
        id: string;
        content: string;
        source_type: string;
        source_label: string;
        importance_score: number;
        created_at: string;
        similarity?: number;
    }>;
    semanticSearchAvailable: boolean;
}

const EMPTY_GRAPH: Graph = { nodes: [], edges: [], groups: [] };
const formatDate = (date: string) => new Date(date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

const SOURCE_COLORS: Record<string, string> = {
    url: '#06b6d4',
    chat: '#6366f1',
    note: '#10b981',
    document: '#f59e0b',
    session: '#a855f7',
};

const SOURCE_LABELS: Record<string, string> = {
    url: 'URL',
    chat: 'Chat',
    note: 'Note',
    document: 'Doc',
    session: 'Session',
};

export default function GraphPage({ params }: Props) {
    const { projectId } = use(params);
    const router = useRouter();
    const [graph, setGraph] = useState<Graph>(EMPTY_GRAPH);
    const [totalConcepts, setTotalConcepts] = useState(0);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState('');
    const [projectName, setProjectName] = useState('');

    // Time Machine: how many concepts are shown, oldest first
    const [timeMachineMode, setTimeMachineMode] = useState(false);
    const [timelinePos, setTimelinePos] = useState(0);
    const [isPlaying, setIsPlaying] = useState(false);
    const timelineMax = graph.nodes.length;
    const visibleCount = timeMachineMode ? timelinePos : timelineMax;
    const timelineLabel = timelinePos > 0 ? formatDate(graph.nodes[Math.min(timelinePos, timelineMax) - 1].createdAt) : 'Beginning of research';

    // Node detail panel state
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [nodeDetail, setNodeDetail] = useState<ConceptDetail | null>(null);
    const [detailLoading, setDetailLoading] = useState(false);
    const [detailError, setDetailError] = useState('');
    const detailRequest = useRef<AbortController | null>(null);

    const fetchGraph = useCallback(async () => {
        setLoading(true);
        setLoadError('');
        try {
            const res = await fetch(`/api/graph?projectId=${projectId}`);
            const data = await res.json();
            if (!res.ok) throw new Error(data.error);
            const built = buildGraph(data.nodes, data.edges);
            setProjectName(data.projectName);
            setTotalConcepts(data.totalConcepts);
            setGraph(built);
            setTimelinePos(built.nodes.length);
            setSelectedId(id => built.nodes.some(n => n.id === id) ? id : null);
        } catch (err) {
            console.error('Graph fetch error:', err);
            setLoadError(err instanceof Error && err.message ? err.message : 'The knowledge graph could not be loaded.');
        } finally {
            setLoading(false);
        }
    }, [projectId]);

    useEffect(() => { fetchGraph(); }, [fetchGraph]);

    useEffect(() => {
        if (!isPlaying) return;
        if (timelinePos >= timelineMax) { setIsPlaying(false); return; }
        const timer = setTimeout(() => setTimelinePos(pos => pos + 1), 250);
        return () => clearTimeout(timer);
    }, [isPlaying, timelinePos, timelineMax]);

    const togglePlayback = () => {
        if (!isPlaying && timelinePos >= timelineMax) setTimelinePos(0);
        setIsPlaying(playing => !playing);
    };
    const toggleTimeMachine = () => {
        setIsPlaying(false);
        setTimelinePos(timelineMax);
        setTimeMachineMode(on => !on);
    };

    const selectConcept = useCallback(async (id: string | null) => {
        // Only the latest selection may fill the panel
        detailRequest.current?.abort();
        setSelectedId(id);
        setNodeDetail(null);
        setDetailError('');
        setDetailLoading(id !== null);
        if (!id) return;

        const request = new AbortController();
        detailRequest.current = request;
        try {
            const res = await fetch(`/api/graph/node?conceptId=${id}&projectId=${projectId}`, { signal: request.signal });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error);
            setNodeDetail(data);
        } catch (err) {
            if (request.signal.aborted) return;
            setDetailError(err instanceof Error && err.message ? err.message : 'Failed to load concept details');
        }
        setDetailLoading(false);
    }, [projectId]);
    const closePanel = () => selectConcept(null);

    const selectedNode = graph.nodes.find(n => n.id === selectedId) ?? null;
    const selectedGroup = graph.groups.find(g => g.id === selectedNode?.group);
    const connections = useMemo(() => {
        const byId = new Map(graph.nodes.map(n => [n.id, n]));
        return graph.edges
            .filter(e => e.source === selectedId || e.target === selectedId)
            .sort((a, b) => b.strength - a.strength)
            .map(e => {
                const outgoing = e.source === selectedId;
                return { id: e.id, type: e.type, verb: RELATIONSHIPS[e.type][outgoing ? 'from' : 'to'], other: byId.get(outgoing ? e.target : e.source)! };
            });
    }, [graph, selectedId]);

    return (
        <div className="flex flex-col h-screen" style={{ background: 'var(--bg-primary)' }}>
            {/* Header */}
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6 py-4 shrink-0 z-10"
                style={{ borderBottom: '1px solid var(--border)', background: 'var(--bg-secondary)' }}>
                <div className="flex items-center gap-4">
                    <button onClick={() => router.back()}
                        className="p-1.5 rounded-lg transition-all hover:opacity-70"
                        style={{ color: 'var(--text-muted)' }}>
                        <ArrowLeft className="w-4 h-4" />
                    </button>
                    <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-xl flex items-center justify-center"
                            style={{ background: 'rgba(6,182,212,0.15)', border: '1px solid rgba(6,182,212,0.3)' }}>
                            <Network className="w-4 h-4" style={{ color: '#06b6d4' }} />
                        </div>
                        <div>
                            <h1 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                                Knowledge Graph
                            </h1>
                            <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                                {projectName || 'Research project'} · {totalConcepts > graph.nodes.length ? `${graph.nodes.length} most mentioned of ${totalConcepts}` : totalConcepts} concepts · {graph.edges.length} relationships
                                {selectedNode && (
                                    <span style={{ color: '#06b6d4' }}> · Viewing: {selectedNode.label}</span>
                                )}
                            </p>
                        </div>
                    </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                    {graph.nodes.length > 0 && (
                        <button onClick={toggleTimeMachine} aria-pressed={timeMachineMode}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all hover:scale-105"
                            style={timeMachineMode
                                ? { background: 'rgba(168,85,247,0.15)', border: '1px solid rgba(168,85,247,0.35)', color: '#a855f7' }
                                : { background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-secondary)' }
                            }
                        >
                            <Clock className="w-3.5 h-3.5" /> Time Machine
                        </button>
                    )}
                    {selectedNode && (
                        <button onClick={closePanel}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all hover:scale-105"
                            style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.2)', color: '#ef4444' }}>
                            <X className="w-3.5 h-3.5" />
                            Close Panel
                        </button>
                    )}
                    <button onClick={fetchGraph}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all hover:scale-105"
                        style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-secondary)' }}>
                        <RefreshCw className="w-3.5 h-3.5" />
                        Refresh
                    </button>
                    <button onClick={() => router.push(`/dashboard/workspace/${projectId}`)}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all hover:scale-105"
                        style={{ background: 'rgba(99,102,241,0.1)', border: '1px solid rgba(99,102,241,0.25)', color: 'var(--accent-light)' }}>
                        <Brain className="w-3.5 h-3.5" />
                        Back to Chat
                    </button>
                </div>
            </div>

            {/* Main: Graph + Detail Panel side by side */}
            <div className="flex flex-col flex-1 overflow-hidden">
                {/* Time Machine Bar */}
                <AnimatePresence>
                    {timeMachineMode && graph.nodes.length > 0 && (
                        <motion.div
                            initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}
                            className="shrink-0 px-6 py-3 border-b overflow-hidden"
                            style={{ background: 'linear-gradient(90deg, rgba(168,85,247,0.07), rgba(99,102,241,0.04))', borderColor: 'rgba(168,85,247,0.2)' }}
                        >
                            <div className="flex items-center gap-4">
                                <div className="flex items-center gap-2 shrink-0">
                                    <button onClick={() => { setIsPlaying(false); setTimelinePos(0); }} title="Reset to beginning"
                                        className="w-7 h-7 rounded-lg flex items-center justify-center transition-all hover:scale-110"
                                        style={{ background: 'rgba(168,85,247,0.1)', border: '1px solid rgba(168,85,247,0.2)', color: '#a855f7' }}
                                    ><SkipBack className="w-3 h-3" /></button>
                                    <button onClick={togglePlayback} title={isPlaying ? 'Pause' : 'Play'}
                                        className="w-7 h-7 rounded-lg flex items-center justify-center transition-all hover:scale-110"
                                        style={{ background: isPlaying ? 'rgba(239,68,68,0.15)' : 'rgba(168,85,247,0.15)', border: `1px solid ${isPlaying ? 'rgba(239,68,68,0.3)' : 'rgba(168,85,247,0.3)'}`, color: isPlaying ? '#ef4444' : '#a855f7' }}
                                    >{isPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}</button>
                                </div>
                                <div className="flex-1">
                                    <input type="range" min={0} max={timelineMax} value={timelinePos}
                                        aria-label="Point in time"
                                        onChange={e => { setIsPlaying(false); setTimelinePos(Number(e.target.value)); }}
                                        className="w-full h-1.5 rounded-full appearance-none cursor-pointer"
                                        style={{ accentColor: '#a855f7', background: `linear-gradient(90deg, #a855f7 ${(timelinePos / Math.max(timelineMax, 1)) * 100}%, rgba(168,85,247,0.15) 0%)` }}
                                    />
                                </div>
                                <div className="shrink-0 text-right min-w-[130px]">
                                    <p className="text-xs font-semibold" style={{ color: '#a855f7' }}>{timelinePos} / {timelineMax} concepts</p>
                                    <p className="text-[10px]" style={{ color: 'var(--text-muted)' }}>{timelineLabel}</p>
                                </div>
                            </div>
                        </motion.div>
                    )}
                </AnimatePresence>

                {/* Graph + Side Panel */}
                <div className="flex flex-1 overflow-hidden relative">
                    {/* Graph Canvas */}
                    <div className={`flex-1 relative transition-all duration-300 ${selectedNode ? 'md:mr-[400px]' : ''}`}>
                        {loading ? (
                            <div className="flex flex-col items-center justify-center h-full gap-4">
                                <Loader2 className="w-8 h-8 animate-spin" style={{ color: 'var(--accent)' }} />
                                <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>Loading knowledge graph...</p>
                            </div>
                        ) : loadError ? (
                            <div role="alert" className="flex flex-col items-center justify-center h-full gap-5 text-center px-8">
                                <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>{loadError}</p>
                                <div className="flex gap-2">
                                    <button onClick={fetchGraph} className="px-4 py-2 rounded-lg text-sm font-semibold text-white" style={{ background: 'var(--accent)' }}>Try again</button>
                                    <button onClick={() => router.push('/dashboard/projects')} className="px-4 py-2 rounded-lg text-sm"
                                        style={{ border: '1px solid var(--border-strong)', color: 'var(--text-secondary)' }}>All projects</button>
                                </div>
                            </div>
                        ) : graph.nodes.length === 0 ? (
                            <div className="flex flex-col items-center justify-center h-full gap-6 text-center px-8">
                                <motion.div
                                    initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }}
                                    className="w-24 h-24 rounded-3xl flex items-center justify-center"
                                    style={{
                                        background: 'linear-gradient(135deg, rgba(6,182,212,0.15), rgba(99,102,241,0.1))',
                                        border: '1px solid rgba(6,182,212,0.25)',
                                    }}>
                                    <Network className="w-12 h-12" style={{ color: '#06b6d4' }} />
                                </motion.div>
                                <div>
                                    <h3 className="text-xl font-semibold mb-2" style={{ color: 'var(--text-primary)' }}>
                                        Your knowledge graph is empty
                                    </h3>
                                    <p className="text-sm max-w-sm" style={{ color: 'var(--text-secondary)' }}>
                                        Start a research conversation and CLARIBB will automatically extract concepts and build your knowledge graph in real time.
                                    </p>
                                </div>
                                <button onClick={() => router.push(`/dashboard/workspace/${projectId}`)}
                                    className="px-6 py-3 rounded-xl text-sm font-semibold text-white"
                                    style={{ background: 'linear-gradient(135deg, #6366f1, #4f46e5)', boxShadow: '0 0 20px rgba(99,102,241,0.4)' }}>
                                    Start Researching →
                                </button>
                            </div>
                        ) : (
                            <KnowledgeGraph graph={graph} visibleCount={visibleCount} selectedId={selectedId} onSelect={selectConcept} />
                        )}
                    </div>

                    {/* Node Detail Panel — Slide in from right */}
                    <AnimatePresence>
                        {selectedNode && (
                            <motion.div
                                key="node-panel"
                                initial={{ x: 420, opacity: 0 }}
                                animate={{ x: 0, opacity: 1 }}
                                exit={{ x: 420, opacity: 0 }}
                                transition={{ type: 'spring', damping: 28, stiffness: 280 }}
                                className="absolute right-0 top-0 h-full overflow-y-auto"
                                style={{
                                    width: '100%',
                                    maxWidth: 400,
                                    background: 'var(--bg-secondary)',
                                    borderLeft: '1px solid var(--border)',
                                    zIndex: 20,
                                }}
                            >
                                {/* Panel header */}
                                <div className="sticky top-0 z-10 px-5 py-4"
                                    style={{ background: 'var(--bg-secondary)', borderBottom: '1px solid var(--border)' }}>
                                    <div className="flex items-start justify-between">
                                        <div className="flex items-center gap-3">
                                            <div className="w-10 h-10 rounded-xl flex items-center justify-center text-base font-bold"
                                                style={{
                                                    background: `${selectedNode.color}20`,
                                                    border: `2px solid ${selectedNode.color}40`,
                                                    color: selectedNode.color,
                                                    boxShadow: `0 0 16px ${selectedNode.color}25`,
                                                }}>
                                                {selectedNode.label.charAt(0).toUpperCase()}
                                            </div>
                                            <div>
                                                <h2 className="text-sm font-bold leading-tight" style={{ color: 'var(--text-primary)' }}>
                                                    {selectedNode.label}
                                                </h2>
                                                {selectedGroup && (
                                                    <span className="text-xs px-2 py-0.5 rounded-full mt-1 inline-block"
                                                        style={{ background: `${selectedNode.color}15`, color: selectedNode.color }}>
                                                        Topic: {selectedGroup.name}
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                        <button onClick={closePanel}
                                            className="p-1.5 rounded-lg transition-all hover:opacity-70"
                                            style={{ color: 'var(--text-muted)' }}>
                                            <X className="w-4 h-4" />
                                        </button>
                                    </div>
                                </div>

                                    <div className="p-5 space-y-6">
                                        {/* Concept stats */}
                                        <div className="grid grid-cols-2 gap-3">
                                            {[
                                                { icon: TrendingUp, label: 'Mentions', value: selectedNode.weight },
                                                { icon: Link2, label: 'Connections', value: connections.length },
                                            ].map(({ icon: Icon, label, value }) => (
                                                <div key={label} className="p-3 rounded-xl" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                                                    <div className="flex items-center gap-2 mb-1" style={{ color: 'var(--text-muted)' }}>
                                                        <Icon className="w-3.5 h-3.5" />
                                                        <span className="text-xs">{label}</span>
                                                    </div>
                                                    <div className="text-xl font-bold" style={{ color: 'var(--text-primary)' }}>{value}</div>
                                                </div>
                                            ))}
                                        </div>

                                        {/* Connected concepts */}
                                        {connections.length > 0 && (
                                            <div>
                                                <div className="flex items-center gap-2 mb-3">
                                                    <Layers className="w-4 h-4" style={{ color: 'var(--text-muted)' }} />
                                                    <h3 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                                                        Connected Concepts ({connections.length})
                                                    </h3>
                                                </div>
                                                <ul className="space-y-1">
                                                    {connections.map(({ id, type, verb, other }) => (
                                                        <li key={id}>
                                                            <button onClick={() => selectConcept(other.id)}
                                                                className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-xs text-left transition-colors hover:bg-white/5">
                                                                <svg width="16" height="6" aria-hidden="true" className="shrink-0">
                                                                    <line x1="0" y1="3" x2="16" y2="3" stroke={RELATIONSHIPS[type].color} strokeWidth="2" strokeDasharray={RELATIONSHIPS[type].dash} />
                                                                </svg>
                                                                <span className="shrink-0" style={{ color: 'var(--text-muted)' }}>{verb}</span>
                                                                <span className="flex-1 font-medium" style={{ color: 'var(--text-primary)' }}>{other.label}</span>
                                                                <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                                                            </button>
                                                        </li>
                                                    ))}
                                                </ul>
                                            </div>
                                        )}

                                        {/* Memory chunks */}
                                        <div>
                                            <div className="flex items-center gap-2 mb-3">
                                                <Database className="w-4 h-4" style={{ color: 'var(--text-muted)' }} />
                                                <h3 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                                                    Related Memories{nodeDetail ? ` (${nodeDetail.memories.length})` : ''}
                                                </h3>
                                            </div>
                                            {nodeDetail && !nodeDetail.semanticSearchAvailable && (
                                                <p className="mb-3 text-xs" style={{ color: 'var(--text-muted)' }}>
                                                    Search by meaning is unavailable right now, so only memories containing the same words are listed.
                                                </p>
                                            )}
                                            {detailLoading ? (
                                                <div className="flex items-center gap-2 py-4 text-xs" style={{ color: 'var(--text-muted)' }}>
                                                    <Loader2 className="w-4 h-4 animate-spin" /> Searching memory for this concept...
                                                </div>
                                            ) : detailError || !nodeDetail ? (
                                                <div role="alert" className="p-4 rounded-xl text-sm" style={{ background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.2)', color: '#fca5a5' }}>
                                                    {detailError}
                                                </div>
                                            ) : nodeDetail.memories.length === 0 ? (
                                                <div className="p-4 rounded-xl text-sm text-center" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)', color: 'var(--text-muted)' }}>
                                                    No memory chunks found for this concept yet.
                                                </div>
                                            ) : (
                                                <div className="space-y-3">
                                                    {nodeDetail.memories.map(mem => (
                                                        <motion.div key={mem.id}
                                                            initial={{ opacity: 0, y: 8 }}
                                                            animate={{ opacity: 1, y: 0 }}
                                                            className="p-3.5 rounded-xl group cursor-default"
                                                            style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
                                                            {/* Source badge + similarity */}
                                                            <div className="flex items-center justify-between mb-2">
                                                                <div className="flex items-center gap-2">
                                                                    <span className="text-xs font-semibold px-2 py-0.5 rounded-full"
                                                                        style={{
                                                                            background: `${SOURCE_COLORS[mem.source_type] || '#6366f1'}15`,
                                                                            color: SOURCE_COLORS[mem.source_type] || '#6366f1',
                                                                        }}>
                                                                        {SOURCE_LABELS[mem.source_type] || mem.source_type}
                                                                    </span>
                                                                    <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                                                                        {mem.source_label.length > 24
                                                                            ? mem.source_label.slice(0, 22) + '…'
                                                                            : mem.source_label}
                                                                    </span>
                                                                </div>
                                                                {mem.similarity != null && (
                                                                    <span className="text-xs font-bold" style={{ color: '#10b981' }}>
                                                                        {(mem.similarity * 100).toFixed(0)}%
                                                                    </span>
                                                                )}
                                                            </div>
                                                            {/* Content preview */}
                                                            <p className="text-xs leading-relaxed"
                                                                style={{ color: 'var(--text-secondary)', display: '-webkit-box', WebkitLineClamp: 4, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                                                                {mem.content}
                                                            </p>
                                                            {/* Importance bar */}
                                                            <div className="flex items-center gap-2 mt-2.5">
                                                                <div className="flex-1 h-1 rounded-full overflow-hidden"
                                                                    style={{ background: 'var(--border)' }}>
                                                                    <div className="h-full rounded-full"
                                                                        style={{
                                                                            width: `${(mem.importance_score || 0.5) * 100}%`,
                                                                            background: 'linear-gradient(90deg, #6366f1, #a855f7)',
                                                                        }} />
                                                                </div>
                                                                <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                                                                    importance
                                                                </span>
                                                            </div>
                                                        </motion.div>
                                                    ))}
                                                </div>
                                            )}
                                        </div>

                                        {/* Open in workspace CTA */}
                                        <button
                                            onClick={() => router.push(`/dashboard/workspace/${projectId}?ask=${encodeURIComponent(`What should I explore next about ${selectedNode.label}?`)}`)}
                                            className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl text-sm font-medium transition-all hover:scale-[1.02]"
                                            style={{
                                                background: 'rgba(99,102,241,0.08)',
                                                border: '1px solid rgba(99,102,241,0.2)',
                                                color: 'var(--accent-light)',
                                            }}>
                                            <BookOpen className="w-4 h-4" />
                                            Ask about this concept
                                            <ChevronRight className="w-3.5 h-3.5" />
                                        </button>
                                    </div>
                            </motion.div>
                        )}
                    </AnimatePresence>
                </div>
            </div>
        </div>
    );
}
