'use client';

import { useState, useEffect } from 'react';
import { createClientSupabaseClient } from '@/lib/supabase/client';
import Link from 'next/link';
import { motion, AnimatePresence } from 'framer-motion';
import { Brain, Check, Clock, ArrowRight, Zap, Users, Building2, ChevronDown, Star, X } from 'lucide-react';
import { ANNUAL_DISCOUNT_PERCENT, MONTHLY_PRICE_INR, annualPrice, formatINR } from '@/lib/plans';

// `available` marks what exists today. During the preview all of it is free, so the paid
// plans list only what they are planned to add.
const PLANS = [
    {
        id: 'free',
        tier: '01',
        name: 'Free',
        priceINR: 0,
        description: 'Everything Claribb can do today, free during the preview. No card required.',
        color: '#6366f1',
        colorBg: 'rgba(99,102,241,0.06)',
        colorBorder: 'rgba(99,102,241,0.2)',
        icon: Brain,
        cta: 'Get Started Free',
        ctaLink: '/auth',
        available: true,
        features: [
            'Research projects with persistent memory',
            '5 AI agents (Recall, Explorer, Critique, Connector, Conflict Detector)',
            'Knowledge Graph',
            'Deep Research mode',
            'Steelman Engine',
            'Belief Evolution Tracker',
            'Trajectory Prediction',
            'Cross-project Serendipity',
            'Voice input (in supported browsers)',
            'Research Briefs',
            'Collab servers with group AI chat',
            'Fair-use limits: 300 AI requests and 15 Deep Research runs a day',
        ],
    },
    {
        id: 'pro',
        tier: '02',
        name: 'Pro',
        priceINR: MONTHLY_PRICE_INR.pro,
        description: 'For researchers who need more than the free allowance. Not on sale yet.',
        color: '#E83E8C',
        colorBg: 'rgba(232,62,140,0.08)',
        colorBorder: 'rgba(232,62,140,0.35)',
        icon: Zap,
        cta: 'Not available yet',
        popular: true,
        available: false,
        features: [
            'Everything in Free',
            'Higher daily limits',
            'Priority email support',
        ],
    },
    {
        id: 'team',
        tier: '03',
        name: 'Team',
        priceINR: MONTHLY_PRICE_INR.team,
        description: 'For labs and research groups. Not on sale yet.',
        color: '#06b6d4',
        colorBg: 'rgba(6,182,212,0.06)',
        colorBorder: 'rgba(6,182,212,0.25)',
        icon: Users,
        cta: 'Not available yet',
        available: false,
        features: [
            'Everything in Pro',
            'Shared memory banks',
            'Collaborative knowledge graph',
            'Admin dashboard',
            'Team analytics',
        ],
    },
    {
        id: 'enterprise',
        tier: '04',
        name: 'Enterprise',
        priceINR: null,
        description: 'For universities and companies with their own requirements. Tell us what you need.',
        color: '#a855f7',
        colorBg: 'rgba(168,85,247,0.06)',
        colorBorder: 'rgba(168,85,247,0.2)',
        icon: Building2,
        cta: 'Contact us',
        ctaLink: '/contact',
        available: false,
        features: [
            'Self-hosted deployment',
            'SSO / SAML authentication',
            'Custom data retention',
            'Audit logs',
        ],
    },
];

const FAQ = [
    { q: 'Can I buy Pro or Team now?', a: 'No. Checkout is switched off and nothing can be charged. The prices shown are what we plan to charge once paid plans launch.' },
    { q: 'What is limited on the free plan?', a: 'There is no cap on projects, memories or sessions. To keep the service usable for everyone, each account can make 300 AI requests and 15 Deep Research runs a day.' },
    { q: 'Is there a free trial for Pro?', a: 'No, there is no trial, and none is needed: every feature that exists today is part of the free plan.' },
    { q: 'How does annual billing work?', a: `A year will cost the same as ten months: ${formatINR(annualPrice(MONTHLY_PRICE_INR.pro))} for Pro and ${formatINR(annualPrice(MONTHLY_PRICE_INR.team))} for Team.` },
    { q: 'Is my research data private?', a: 'Your projects, memories and sessions are only accessible to your account, and we do not train models on them. To answer you, questions and the relevant memories are sent to our AI providers (Groq and Cohere), and web searches go to a search provider.' },
];

export default function PricingPage() {
    const [billingCycle, setBillingCycle] = useState<'monthly' | 'annual'>('monthly');
    const [openFaq, setOpenFaq] = useState<number | null>(null);
    const [showUnavailable, setShowUnavailable] = useState(false);
    const [userName, setUserName] = useState('');

    useEffect(() => {
        const supabase = createClientSupabaseClient();
        supabase.auth.getUser().then(({ data }) => {
            if (data?.user?.user_metadata?.name) {
                setUserName(data.user.user_metadata.name);
            } else if (data?.user?.email) {
                setUserName(data.user.email.split('@')[0]);
            }
        });
    }, []);

    return (
        <div style={{ background: '#08080a', minHeight: '100vh', fontFamily: "'Inter', sans-serif" }}>
            {/* Checkout is unavailable */}
            <AnimatePresence>
                {showUnavailable && (
                    <motion.div
                        initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                        onClick={() => setShowUnavailable(false)}
                        style={{
                            position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
                            background: 'rgba(0,0,0,0.8)', backdropFilter: 'blur(8px)',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            zIndex: 100, padding: 24,
                        }}
                    >
                        <motion.div
                            initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.95, opacity: 0 }}
                            onClick={e => e.stopPropagation()}
                            style={{
                                background: '#111', border: '1px solid #222', borderRadius: 16,
                                padding: 32, maxWidth: 420, width: '100%', textAlign: 'center',
                                position: 'relative',
                            }}
                        >
                            <button onClick={() => setShowUnavailable(false)}
                                style={{ position: 'absolute', top: 16, right: 16, background: 'transparent', border: 'none', color: '#666', cursor: 'pointer' }}>
                                <X size={20} />
                            </button>
                            <div style={{ width: 56, height: 56, borderRadius: 28, background: 'rgba(232,62,140,0.1)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 20px' }}>
                                <Zap size={28} style={{ color: '#E83E8C' }} />
                            </div>
                            <h3 style={{ fontSize: 22, fontWeight: 700, color: '#fff', marginBottom: 12 }}>Paid plans are not available yet</h3>
                            <p style={{ fontSize: 15, color: '#aaa', lineHeight: 1.6, margin: 0 }}>
                                {userName ? <><span style={{ color: '#fff', fontWeight: 600 }}>{userName}</span>, checkout</> : 'Checkout'} is not open and you cannot be charged. Every feature that exists today is free to use in the meantime.
                            </p>
                            <button onClick={() => setShowUnavailable(false)}
                                style={{
                                    marginTop: 24, width: '100%', padding: '12px 0', borderRadius: 10,
                                    background: '#fff', color: '#000', fontSize: 14, fontWeight: 600,
                                    border: 'none', cursor: 'pointer',
                                }}>
                                Got it
                            </button>
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>

            {/* Nav */}
            <nav style={{
                position: 'fixed', top: 0, left: 0, right: 0, zIndex: 50,
                background: 'rgba(8,8,10,0.92)', backdropFilter: 'blur(18px)',
                borderBottom: '1px solid rgba(255,255,255,0.06)',
            }}>
                <div style={{ maxWidth: 1200, margin: '0 auto', padding: '0 32px', height: 56, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <Link href="/" style={{ display: 'flex', alignItems: 'center', gap: 8, textDecoration: 'none' }}>
                        <Brain size={18} style={{ color: '#E83E8C' }} />
                        <span style={{ fontSize: 15, fontWeight: 600, color: '#fff', letterSpacing: '-0.02em' }}>Claribb.AI</span>
                    </Link>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 24 }}>
                        <Link href="/" style={{ fontSize: 13.5, color: 'rgba(255,255,255,0.45)', textDecoration: 'none' }}>Home</Link>
                        <Link href="/contact" style={{ fontSize: 13.5, color: 'rgba(255,255,255,0.45)', textDecoration: 'none' }}>Contact</Link>
                        <Link href="/auth" style={{
                            fontSize: 13.5, fontWeight: 500, color: '#fff',
                            background: '#E83E8C', padding: '6px 16px', borderRadius: 8, textDecoration: 'none',
                        }}>Get started</Link>
                    </div>
                </div>
            </nav>

            <div style={{ paddingTop: 80 }}>
                {/* Hero */}
                <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5 }}
                    style={{ textAlign: 'center', padding: '64px 24px 48px' }}>
                    <div style={{
                        display: 'inline-flex', alignItems: 'center', gap: 6, padding: '5px 14px',
                        borderRadius: 100, border: '1px solid rgba(232,62,140,0.3)',
                        background: 'rgba(232,62,140,0.08)', marginBottom: 20,
                    }}>
                        <Star size={11} style={{ color: '#E83E8C' }} />
                        <span style={{ fontSize: 11, fontWeight: 600, color: '#E83E8C', letterSpacing: '0.06em', textTransform: 'uppercase' }}>Free during the preview</span>
                    </div>
                    <h1 style={{ fontSize: 'clamp(36px, 5vw, 58px)', fontWeight: 800, color: '#fff', letterSpacing: '-0.04em', lineHeight: 1.08, margin: '0 0 16px' }}>
                        Research intelligence,<br />
                        <span style={{ background: 'linear-gradient(135deg, #E83E8C, #A78BD4)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent' }}>
                            priced for everyone
                        </span>
                    </h1>
                    <p style={{ fontSize: 16, color: 'rgba(255,255,255,0.4)', maxWidth: 480, margin: '0 auto 36px', lineHeight: 1.7 }}>
                        Everything is free today. Paid plans are planned at the prices below and cannot be bought yet.
                    </p>

                    {/* Billing toggle */}
                    <div style={{
                        display: 'inline-flex', alignItems: 'center', gap: 0,
                        background: 'rgba(255,255,255,0.04)', borderRadius: 10,
                        border: '1px solid rgba(255,255,255,0.08)', padding: 3,
                    }}>
                        {(['monthly', 'annual'] as const).map(c => (
                            <button key={c} onClick={() => setBillingCycle(c)}
                                style={{
                                    padding: '7px 20px', borderRadius: 7, fontSize: 13, fontWeight: 500,
                                    border: 'none', cursor: 'pointer', transition: 'all 0.2s',
                                    background: billingCycle === c ? '#fff' : 'transparent',
                                    color: billingCycle === c ? '#09090b' : 'rgba(255,255,255,0.45)',
                                }}>
                                {c === 'monthly' ? 'Monthly' : 'Annual'}
                                {c === 'annual' && <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, color: billingCycle === 'annual' ? '#16a34a' : '#6ee7b7', background: billingCycle === 'annual' ? 'rgba(22,163,74,0.12)' : 'rgba(110,231,183,0.12)', padding: '2px 6px', borderRadius: 4 }}>-{ANNUAL_DISCOUNT_PERCENT}%</span>}
                            </button>
                        ))}
                    </div>
                </motion.div>

                {/* Pricing Cards */}
                <div style={{ maxWidth: 1200, margin: '0 auto', padding: '0 24px 80px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(270px, 1fr))', gap: 20 }}>
                    {PLANS.map((plan, i) => {
                        const Icon = plan.icon;
                        return (
                            <motion.div key={plan.id}
                                initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.08 }}
                                style={{
                                    border: `1px solid ${plan.popular ? plan.color : plan.colorBorder}`,
                                    borderRadius: 20,
                                    background: plan.popular ? `linear-gradient(160deg, ${plan.colorBg}, rgba(8,8,10,0.9))` : 'rgba(255,255,255,0.02)',
                                    position: 'relative',
                                    overflow: 'hidden',
                                    boxShadow: plan.popular ? `0 0 60px ${plan.color}20` : 'none',
                                    display: 'flex', flexDirection: 'column',
                                }}>
                                {plan.popular && (
                                    <div style={{
                                        position: 'absolute', top: 16, right: 16,
                                        background: plan.color, color: '#fff', fontSize: 10,
                                        fontWeight: 700, padding: '3px 10px', borderRadius: 20, letterSpacing: '0.06em',
                                    }}>PLANNED</div>
                                )}

                                {/* Card Header */}
                                <div style={{ padding: '28px 28px 20px', borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
                                        <div style={{
                                            width: 36, height: 36, borderRadius: 10, display: 'flex', alignItems: 'center', justifyContent: 'center',
                                            background: `${plan.color}18`, border: `1px solid ${plan.color}35`,
                                        }}>
                                            <Icon size={17} style={{ color: plan.color }} />
                                        </div>
                                        <div>
                                            <div style={{ fontSize: 9, fontWeight: 700, color: plan.color, letterSpacing: '0.1em', textTransform: 'uppercase', opacity: 0.7 }}>TIER {plan.tier}</div>
                                            <div style={{ fontSize: 16, fontWeight: 700, color: '#fff', lineHeight: 1.1 }}>{plan.name}</div>
                                        </div>
                                    </div>

                                    {/* Price */}
                                    <div style={{ marginBottom: 8 }}>
                                        {plan.priceINR === null ? (
                                            <div style={{ fontSize: 36, fontWeight: 800, color: '#fff', letterSpacing: '-0.04em' }}>Custom</div>
                                        ) : plan.priceINR === 0 ? (
                                            <div style={{ display: 'flex', alignItems: 'baseline', gap: 2 }}>
                                                <span style={{ fontSize: 36, fontWeight: 800, color: '#fff', letterSpacing: '-0.04em' }}>₹0</span>
                                                <span style={{ fontSize: 13, color: 'rgba(255,255,255,0.35)' }}>/mo</span>
                                            </div>
                                        ) : (
                                            <div>
                                                <div style={{ display: 'flex', alignItems: 'baseline', gap: 2 }}>
                                                    <span style={{ fontSize: 36, fontWeight: 800, color: '#fff', letterSpacing: '-0.04em' }}>
                                                        {formatINR(billingCycle === 'annual' ? Math.round(annualPrice(plan.priceINR) / 12) : plan.priceINR)}
                                                    </span>
                                                    <span style={{ fontSize: 13, color: 'rgba(255,255,255,0.35)' }}>/mo</span>
                                                </div>
                                                {billingCycle === 'annual' && (
                                                    <div style={{ fontSize: 11, color: '#6ee7b7', marginTop: 3 }}>
                                                        {formatINR(annualPrice(plan.priceINR))} billed annually · 2 months free
                                                    </div>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                    <p style={{ fontSize: 12.5, color: 'rgba(255,255,255,0.4)', lineHeight: 1.5, margin: 0 }}>{plan.description}</p>
                                </div>

                                {/* Features */}
                                <div style={{ padding: '20px 28px', flex: 1 }}>
                                    <div style={{ fontSize: 10, fontWeight: 700, color: 'rgba(255,255,255,0.3)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: 12 }}>
                                        {plan.available ? <>What&apos;s included</> : 'Planned'}
                                    </div>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
                                        {plan.features.map((f, fi) => (
                                            <div key={fi} style={{ display: 'flex', alignItems: 'flex-start', gap: 9 }}>
                                                <div style={{
                                                    width: 16, height: 16, borderRadius: 5, flexShrink: 0, marginTop: 1,
                                                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                                                    background: `${plan.color}20`, border: `1px solid ${plan.color}40`,
                                                }}>
                                                    {plan.available
                                                        ? <Check size={9} style={{ color: plan.color }} strokeWidth={3} />
                                                        : <Clock size={9} style={{ color: plan.color }} strokeWidth={2.5} />
                                                    }
                                                </div>
                                                <span style={{ fontSize: 12.5, color: plan.available ? 'rgba(255,255,255,0.75)' : 'rgba(255,255,255,0.5)', lineHeight: 1.4 }}>{f}</span>
                                            </div>
                                        ))}
                                    </div>
                                </div>

                                {/* CTA */}
                                <div style={{ padding: '0 28px 28px' }}>
                                    {plan.ctaLink ? (
                                        <Link href={plan.ctaLink} style={{
                                            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                                            width: '100%', padding: '11px 0', borderRadius: 10, fontSize: 13.5, fontWeight: 600,
                                            textDecoration: 'none', transition: 'all 0.2s',
                                            background: (plan as { popular?: boolean }).popular ? plan.color : 'transparent',
                                            color: (plan as { popular?: boolean }).popular ? '#fff' : plan.color,
                                            border: `1px solid ${(plan as { popular?: boolean }).popular ? 'transparent' : plan.color + '60'}`,
                                        }}>
                                            {plan.cta} <ArrowRight size={14} />
                                        </Link>
                                    ) : (
                                        <button onClick={() => setShowUnavailable(true)}
                                            style={{
                                                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
                                                width: '100%', padding: '11px 0', borderRadius: 10, fontSize: 13.5, fontWeight: 600,
                                                border: 'none', cursor: 'pointer', transition: 'all 0.2s',
                                                background: plan.popular ? plan.color : 'transparent',
                                                color: plan.popular ? '#fff' : plan.color,
                                                outline: plan.popular ? 'none' : `1px solid ${plan.color}60`,
                                            }}>
                                            {plan.cta}
                                        </button>
                                    )}
                                </div>
                            </motion.div>
                        );
                    })}
                </div>

                {/* Compare section */}
                <div style={{ maxWidth: 1100, margin: '80px auto', padding: '0 24px' }}>
                    <div style={{ textAlign: 'center', marginBottom: 48 }}>
                        <h2 style={{ fontSize: 'clamp(28px, 4vw, 40px)', fontWeight: 800, color: '#fff', letterSpacing: '-0.03em', margin: '0 0 12px' }}>
                            Every plan runs all 5 agents
                        </h2>
                        <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.35)', margin: 0 }}>
                            Recall · Explorer · Critique · Connector · Conflict Detector
                        </p>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', gap: 16, overflowX: 'auto' }}>
                        {[
                            { name: 'Recall Agent', desc: 'Semantic memory search across all your sessions', color: '#6366f1' },
                            { name: 'Explorer Agent', desc: 'Live web research when memory has gaps', color: '#06b6d4' },
                            { name: 'Critique Agent', desc: "Devil's advocate — surfaces your blind spots", color: '#f59e0b' },
                            { name: 'Connector Agent', desc: 'Cross-topic pattern discovery', color: '#10b981' },
                            { name: 'Conflict Detector', desc: 'Catches contradictions in your knowledge base', color: '#f43f5e' },
                        ].map((a) => (
                            <div key={a.name} style={{
                                padding: '18px 20px', borderRadius: 14,
                                background: `${a.color}08`, border: `1px solid ${a.color}25`,
                            }}>
                                <div style={{ fontSize: 13, fontWeight: 700, color: a.color, marginBottom: 5 }}>{a.name}</div>
                                <div style={{ fontSize: 11.5, color: 'rgba(255,255,255,0.4)', lineHeight: 1.5 }}>{a.desc}</div>
                            </div>
                        ))}
                    </div>
                </div>

                {/* FAQ */}
                <div style={{ maxWidth: 720, margin: '0 auto 80px', padding: '0 24px' }}>
                    <h2 style={{ fontSize: 'clamp(24px, 3vw, 36px)', fontWeight: 800, color: '#fff', textAlign: 'center', letterSpacing: '-0.03em', marginBottom: 40 }}>
                        Frequently asked
                    </h2>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                        {FAQ.map((item, i) => (
                            <div key={i} style={{
                                border: '1px solid rgba(255,255,255,0.07)', borderRadius: 14,
                                background: 'rgba(255,255,255,0.02)', overflow: 'hidden',
                            }}>
                                <button onClick={() => setOpenFaq(openFaq === i ? null : i)}
                                    style={{
                                        width: '100%', padding: '16px 20px', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                                        background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left',
                                    }}>
                                    <span style={{ fontSize: 14, fontWeight: 600, color: 'rgba(255,255,255,0.85)' }}>{item.q}</span>
                                    <ChevronDown size={16} style={{ color: 'rgba(255,255,255,0.3)', transform: openFaq === i ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s', flexShrink: 0, marginLeft: 12 }} />
                                </button>
                                <AnimatePresence>
                                    {openFaq === i && (
                                        <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2 }}>
                                            <div style={{ padding: '0 20px 18px', fontSize: 13.5, color: 'rgba(255,255,255,0.45)', lineHeight: 1.7 }}>{item.a}</div>
                                        </motion.div>
                                    )}
                                </AnimatePresence>
                            </div>
                        ))}
                    </div>
                </div>

                {/* CTA Bottom */}
                <div style={{ textAlign: 'center', padding: '0 24px 80px' }}>
                    <div style={{
                        maxWidth: 600, margin: '0 auto', padding: '48px 40px', borderRadius: 24,
                        background: 'linear-gradient(135deg, rgba(232,62,140,0.08), rgba(167,139,212,0.06))',
                        border: '1px solid rgba(232,62,140,0.2)',
                    }}>
                        <h3 style={{ fontSize: 28, fontWeight: 800, color: '#fff', letterSpacing: '-0.03em', margin: '0 0 10px' }}>Still deciding?</h3>
                        <p style={{ fontSize: 14, color: 'rgba(255,255,255,0.4)', margin: '0 0 28px', lineHeight: 1.6 }}>
                            Start free, and tell us what you would need from a paid plan.
                        </p>
                        <div style={{ display: 'flex', gap: 12, justifyContent: 'center', flexWrap: 'wrap' }}>
                            <Link href="/auth" style={{
                                display: 'inline-flex', alignItems: 'center', gap: 6,
                                padding: '11px 24px', borderRadius: 10, fontSize: 14, fontWeight: 600,
                                background: '#E83E8C', color: '#fff', textDecoration: 'none',
                            }}>
                                Start for free <ArrowRight size={14} />
                            </Link>
                            <Link href="/contact" style={{
                                display: 'inline-flex', alignItems: 'center', gap: 6,
                                padding: '11px 24px', borderRadius: 10, fontSize: 14, fontWeight: 500,
                                background: 'rgba(255,255,255,0.05)', color: 'rgba(255,255,255,0.7)',
                                border: '1px solid rgba(255,255,255,0.1)', textDecoration: 'none',
                            }}>
                                Talk to us
                            </Link>
                        </div>
                    </div>
                </div>

                {/* Footer */}
                <footer style={{ borderTop: '1px solid rgba(255,255,255,0.06)', padding: '24px', textAlign: 'center' }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
                        <Brain size={14} style={{ color: 'rgba(255,255,255,0.2)' }} />
                        <span style={{ fontSize: 13, color: 'rgba(255,255,255,0.25)' }}>Claribb.AI © 2026 — Multi-Agent Research Intelligence</span>
                    </div>
                </footer>
            </div>
        </div>
    );
}
