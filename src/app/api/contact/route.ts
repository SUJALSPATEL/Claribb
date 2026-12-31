import { NextRequest, NextResponse } from 'next/server';
import nodemailer from 'nodemailer';
import { ApiError, errorResponse, readJson, requireText } from '@/lib/api/errors';
import { limitContact } from '@/lib/security/rate-limit';

export const runtime = 'nodejs';

const CONTACT_EMAIL = process.env.CONTACT_EMAIL || '4434sujal@gmail.com';

/** One line without control characters: these values end up in email headers. */
const singleLine = (text: string) => text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim();
const optional = (value: unknown, name: string, maxLength: number, fallback: string) =>
    typeof value === 'string' && value.trim() ? singleLine(requireText(value, name, maxLength)) : fallback;

export async function POST(req: NextRequest) {
    try {
        const body = await readJson(req);

        // Hidden from people, but bots fill it in. Answer normally so they learn nothing.
        if (typeof body.website === 'string' && body.website.trim()) return NextResponse.json({ success: true });

        const name = singleLine(requireText(body.name, 'Name', 100));
        const email = requireText(body.email, 'Email', 254);
        const message = requireText(body.message, 'Message', 5000);
        const company = optional(body.company, 'Company', 150, 'Not provided');
        const subject = optional(body.subject, 'Subject', 150, 'General enquiry');
        if (!/^[^\s@<>,;:"()[\]\\]+@[^\s@<>,;:"()[\]\\]+\.[^\s@<>,;:"()[\]\\]+$/.test(email)) {
            throw new ApiError(400, 'Please provide a valid email address');
        }

        await limitContact(req);

        const { SMTP_HOST, SMTP_USER, SMTP_PASSWORD } = process.env;
        if (!SMTP_HOST || !SMTP_USER || !SMTP_PASSWORD) {
            console.error('[contact] SMTP_HOST, SMTP_USER and SMTP_PASSWORD are required');
            throw new ApiError(503, 'The contact form is unavailable right now. Please try again later.');
        }

        await nodemailer.createTransport({
            host: SMTP_HOST,
            port: Number(process.env.SMTP_PORT || 587),
            secure: process.env.SMTP_SECURE === 'true',
            auth: { user: SMTP_USER, pass: SMTP_PASSWORD },
        }).sendMail({
            from: process.env.SMTP_FROM || SMTP_USER,
            to: CONTACT_EMAIL,
            replyTo: email,
            subject: `[Claribb Contact] ${subject} — ${name}`,
            text: `Name: ${name}\nEmail: ${email}\nCompany / Institution: ${company}\nSubject: ${subject}\n\n${message}`,
        });

        return NextResponse.json({ success: true });
    } catch (error) {
        return errorResponse(error, 'contact', 'Failed to send message');
    }
}
