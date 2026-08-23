import { NextRequest, NextResponse } from 'next/server';
import nodemailer from 'nodemailer';

const CONTACT_EMAIL = '4434sujal@gmail.com';

export async function POST(req: NextRequest) {
    try {
        const { name, email, company, subject, message } = await req.json();

        if (typeof name !== 'string' || typeof email !== 'string' || typeof message !== 'string' || !name.trim() || !email.trim() || !message.trim()) {
            return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
        }

        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
            return NextResponse.json({ error: 'Please provide a valid email address' }, { status: 400 });
        }

        const smtpHost = process.env.SMTP_HOST;
        const smtpUser = process.env.SMTP_USER;
        const smtpPassword = process.env.SMTP_PASSWORD;
        if (!smtpHost || !smtpUser || !smtpPassword) {
            console.error('Contact email is not configured: SMTP_HOST, SMTP_USER, and SMTP_PASSWORD are required');
            return NextResponse.json({ error: 'Contact email is not configured yet' }, { status: 503 });
        }

        const transporter = nodemailer.createTransport({
            host: smtpHost,
            port: Number(process.env.SMTP_PORT || 587),
            secure: process.env.SMTP_SECURE === 'true',
            auth: { user: smtpUser, pass: smtpPassword },
        });

        await transporter.sendMail({
            from: process.env.SMTP_FROM || smtpUser,
            to: CONTACT_EMAIL,
            replyTo: email.trim(),
            subject: `[Claribb Contact] ${String(subject || 'General enquiry').trim()} — ${name.trim()}`,
            text: `Name: ${name.trim()}\nEmail: ${email.trim()}\nCompany / Institution: ${String(company || 'Not provided').trim()}\nSubject: ${String(subject || 'General enquiry').trim()}\n\n${message.trim()}`,
        });

        return NextResponse.json({ success: true });
    } catch (err) {
        console.error('Contact API error:', err);
        return NextResponse.json({ error: 'Failed to send message' }, { status: 500 });
    }
}
