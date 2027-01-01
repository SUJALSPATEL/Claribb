import type { RelationshipType } from './model';

/** How each kind of link is drawn, and how it reads from the concept at either end. */
export const RELATIONSHIPS: Record<RelationshipType, { label: string; from: string; to: string; color: string; dash?: string }> = {
    supports: { label: 'Supports', from: 'supports', to: 'supported by', color: '#5f9f7f' },
    extends: { label: 'Extends', from: 'extends', to: 'extended by', color: '#7d86b8' },
    references: { label: 'References', from: 'references', to: 'referenced by', color: '#7a7a85', dash: '1 5' },
    related: { label: 'Related', from: 'related to', to: 'related to', color: '#7a7a85' },
    questions: { label: 'Questions', from: 'questions', to: 'questioned by', color: '#c9a24a', dash: '2 5' },
    contradicts: { label: 'Contradicts', from: 'contradicts', to: 'contradicted by', color: '#f0616d', dash: '7 5' },
};

export const RELATIONSHIP_TYPES = Object.keys(RELATIONSHIPS) as RelationshipType[];
