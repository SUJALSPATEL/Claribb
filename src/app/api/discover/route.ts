import { NextRequest, NextResponse } from 'next/server';
import { ApiError, errorResponse } from '@/lib/api/errors';
import { requireUser } from '@/lib/auth/guard';
import { NEWS_CATEGORIES, newsByCategory, newsSearchTerms, searchNews, type NewsCategory } from '@/lib/news';
import { limitNewsSearch } from '@/lib/security/rate-limit';

export async function GET(req: NextRequest) {
    try {
        // Signed-in users only: every request can spend from the small daily news allowance
        const user = await requireUser(req);
        const { searchParams } = new URL(req.url);
        const query = searchParams.get('q')?.trim();

        if (query) {
            const terms = newsSearchTerms(query);
            if (terms.join(' ').length < 3) throw new ApiError(400, 'Search for at least 3 letters.');
            await limitNewsSearch(user.id);
            return NextResponse.json({ articles: await searchNews(terms) }, { headers: PRIVATE });
        }

        const category = (searchParams.get('category') ?? NEWS_CATEGORIES[0]) as NewsCategory;
        if (!NEWS_CATEGORIES.includes(category)) throw new ApiError(400, 'Unknown category');
        return NextResponse.json({ articles: await newsByCategory(category) }, { headers: PRIVATE });
    } catch (error) {
        return errorResponse(error, 'discover', 'News could not be loaded. Please try again.');
    }
}

/** Shared caches must not answer for the sign-in check. */
const PRIVATE = { 'Cache-Control': 'private, no-store' };
