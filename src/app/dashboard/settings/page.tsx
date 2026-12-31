'use client';

import { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import { User, Shield, Database, Loader2, CheckCircle } from 'lucide-react';
import type { Preferences } from '@/lib/settings/preferences';

const MEMORY_SWITCHES: Array<{ key: keyof Preferences; title: string; description: string }> = [
    { key: 'autoSaveMemory', title: 'Auto-save chat responses', description: 'Store CLARIBB answers as memory chunks' },
    { key: 'autoExtractConcepts', title: 'Auto-extract concepts', description: 'Build knowledge graph from conversations' },
];

function Section({ icon: Icon, title, color, children }: {
    icon: React.ElementType; title: string; color: string; children: React.ReactNode;
}) {
    return (
        <div className="p-6 rounded-2xl mb-6" style={{ background: 'var(--bg-card)', border: '1px solid var(--border)' }}>
            <div className="flex items-center gap-3 mb-5">
                <div className="w-9 h-9 rounded-xl flex items-center justify-center" style={{ background: `${color}15`, border: `1px solid ${color}30` }}>
                    <Icon className="w-4.5 h-4.5" style={{ color }} />
                </div>
                <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>{title}</h2>
            </div>
            {children}
        </div>
    );
}

export default function SettingsPage() {
    const [email, setEmail] = useState('');
    const [name, setName] = useState('');
    const [domain, setDomain] = useState('');
    const [preferences, setPreferences] = useState<Preferences | null>(null);
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        fetch('/api/settings')
            .then(async res => {
                const data = await res.json();
                if (!res.ok) throw new Error(data.error);
                setEmail(data.email);
                setName(data.fullName);
                setDomain(data.researchDomain);
                setPreferences(data.preferences);
            })
            .catch(err => {
                console.error('[settings]', err);
                setError('Your settings could not be loaded. Reload the page to try again.');
            });
    }, []);

    const handleSave = async () => {
        if (!preferences) return;
        setSaving(true);
        setSaved(false);
        setError('');
        try {
            const res = await fetch('/api/settings', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fullName: name, researchDomain: domain, preferences }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error);
            setPreferences(data.preferences);
            setSaved(true);
            setTimeout(() => setSaved(false), 3000);
        } catch (err) {
            setError(err instanceof Error && err.message ? err.message : 'Your settings could not be saved.');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="p-8 max-w-2xl mx-auto">
            <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} className="mb-8">
                <h1 className="text-3xl font-bold mb-1" style={{ color: 'var(--text-primary)' }}>Settings</h1>
                <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>Manage your CLARIBB workspace preferences</p>
            </motion.div>

            <Section icon={User} title="Profile" color="#6366f1">
                <div className="space-y-4">
                    <div>
                        <label className="block text-sm font-medium mb-2" style={{ color: 'var(--text-secondary)' }}>Full Name</label>
                        <input
                            type="text"
                            value={name}
                            onChange={e => setName(e.target.value)}
                            placeholder="Your name"
                            className="w-full px-4 py-3 rounded-xl text-sm"
                            style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}
                        />
                    </div>
                    <div>
                        <label className="block text-sm font-medium mb-2" style={{ color: 'var(--text-secondary)' }}>Email</label>
                        <input
                            type="email"
                            value={email}
                            disabled
                            className="w-full px-4 py-3 rounded-xl text-sm opacity-50 cursor-not-allowed"
                            style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}
                        />
                    </div>
                    <div>
                        <label className="block text-sm font-medium mb-2" style={{ color: 'var(--text-secondary)' }}>Research Domain</label>
                        <input
                            type="text"
                            value={domain}
                            onChange={e => setDomain(e.target.value)}
                            placeholder="e.g. AI Policy, Computational Biology..."
                            className="w-full px-4 py-3 rounded-xl text-sm"
                            style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}
                        />
                        <p className="text-xs mt-1.5" style={{ color: 'var(--text-muted)' }}>
                            Helps CLARIBB tailor its responses to your field
                        </p>
                    </div>
                </div>
            </Section>

            <Section icon={Database} title="Memory & Storage" color="#06b6d4">
                <div className="space-y-4">
                    {MEMORY_SWITCHES.map(({ key, title, description }) => {
                        const on = preferences?.[key] ?? false;
                        return (
                            <div key={key} className="flex items-center justify-between p-4 rounded-xl" style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)' }}>
                                <div>
                                    <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{title}</p>
                                    <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>{description}</p>
                                </div>
                                <button type="button" role="switch" aria-checked={on} aria-label={title} disabled={!preferences}
                                    onClick={() => setPreferences(current => current && { ...current, [key]: !current[key] })}
                                    className="w-10 h-6 rounded-full flex items-center px-1 shrink-0 transition-colors disabled:opacity-40"
                                    style={{ background: on ? 'var(--accent)' : 'rgba(255,255,255,0.12)' }}>
                                    <span className={`w-4 h-4 rounded-full bg-white transition-all ${on ? 'ml-auto' : ''}`} />
                                </button>
                            </div>
                        );
                    })}
                    <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                        Applies to new answers. Conversations themselves are always saved to their session.
                    </p>
                </div>
            </Section>

            <Section icon={Shield} title="AI Agents" color="#10b981">
                <div className="space-y-3">
                    {[
                        { name: 'Recall Agent', desc: 'Searches your semantic memory for relevant context', color: '#6366f1' },
                        { name: 'Explorer Agent', desc: 'Web search when memory confidence is low', color: '#06b6d4' },
                        { name: 'Critique Agent', desc: 'Identifies weaknesses and counterarguments', color: '#f59e0b' },
                        { name: 'Connector Agent', desc: 'Finds non-obvious cross-topic connections', color: '#10b981' },
                        { name: 'Conflict Detector', desc: 'Spots contradictions between your memories and new findings', color: '#f43f5e' },
                    ].map(agent => (
                        <div key={agent.name} className="flex items-center justify-between p-3 rounded-xl" style={{ background: 'var(--bg-elevated)', border: '1px solid var(--border)' }}>
                            <div className="flex items-center gap-3">
                                <div className="w-2 h-2 rounded-full" style={{ background: agent.color }} />
                                <div>
                                    <p className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>{agent.name}</p>
                                    <p className="text-xs" style={{ color: 'var(--text-muted)' }}>{agent.desc}</p>
                                </div>
                            </div>
                        </div>
                    ))}
                </div>
            </Section>

            <div className="flex items-center gap-4">
                <button
                    onClick={handleSave}
                    disabled={saving || !preferences}
                    className="flex items-center gap-2 px-6 py-3 rounded-xl text-sm font-semibold text-white transition-all hover:scale-105 disabled:opacity-50"
                    style={{ background: 'linear-gradient(135deg, #6366f1, #4f46e5)', boxShadow: '0 0 20px rgba(99,102,241,0.35)' }}
                >
                    {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : saved ? <CheckCircle className="w-4 h-4" /> : null}
                    {saved ? 'Saved!' : saving ? 'Saving...' : 'Save Changes'}
                </button>
                {saved && <span className="text-sm" style={{ color: '#10b981' }}>✓ Settings updated</span>}
                {error && <span role="alert" className="text-sm" style={{ color: '#fca5a5' }}>{error}</span>}
            </div>
        </div>
    );
}
