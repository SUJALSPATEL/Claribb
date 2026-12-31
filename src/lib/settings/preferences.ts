import { createAdminSupabaseClient } from '@/lib/supabase/server';

export interface Preferences {
    /** Store chat answers as memory. */
    autoSaveMemory: boolean;
    /** Add concepts from chat answers to the knowledge graph. */
    autoExtractConcepts: boolean;
}

export interface UserSettings {
    preferences: Preferences;
    researchDomain: string;
}

const DEFAULTS: Preferences = { autoSaveMemory: true, autoExtractConcepts: true };

/** Reads the stored JSON, falling back to the default for anything missing or malformed. */
export function parsePreferences(stored: unknown): Preferences {
    const source = (stored && typeof stored === 'object' ? stored : {}) as Record<string, unknown>;
    const read = (key: keyof Preferences) => typeof source[key] === 'boolean' ? source[key] : DEFAULTS[key];
    return { autoSaveMemory: read('autoSaveMemory'), autoExtractConcepts: read('autoExtractConcepts') };
}

/** Throws on a failed read, so an opt-out is never mistaken for the default. */
export async function getUserSettings(userId: string): Promise<UserSettings> {
    const { data, error } = await createAdminSupabaseClient()
        .from('user_profiles')
        .select('preferences, research_domain')
        .eq('id', userId)
        .maybeSingle();
    if (error) throw new Error(`Settings lookup failed: ${error.message}`);
    return { preferences: parsePreferences(data?.preferences), researchDomain: data?.research_domain ?? '' };
}
