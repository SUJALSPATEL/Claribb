# Payments: status and launch requirements

**Status: switched off.** `/api/payments/create-order` and `/api/payments/verify` always answer
`503`, no payment SDK is installed, and the pricing page has no checkout. Nothing can be charged.

The previous implementation was removed from service because it was not safe to launch: a
verified payment was not tied to a stored order, and nothing recorded or enforced a plan.

## Before switching payments on

1. **Business setup**: a live payment provider account with completed KYC, and terms of
   service, privacy, refund and cancellation policies on the site. Take advice on GST.
2. **Prices on the server only.** Read the amount from `src/lib/plans.ts` by plan id and billing
   period. Never accept an amount from the browser.
3. **Store orders.** A table with user, plan, period, amount, currency, provider order id and
   status, writable only by the service role.
4. **Verify payments.** Check the signature with a constant-time comparison, then confirm with
   the provider that the payment belongs to that order and user, is captured, and has the
   expected amount and currency.
5. **Webhooks as the source of truth.** Verify signatures on the raw body, and make handling
   idempotent by storing event ids. The browser may close before the callback arrives.
6. **Subscriptions.** Renewal, failed payment, cancellation, refund, and end of period.
7. **Entitlements.** Store the plan in a table users cannot write (not `user_profiles`, which
   they can edit) and enforce its limits in the API.
8. **Tests** in the provider's test mode: success, failure, tampered signature, wrong amount,
   someone else's order, replayed webhook, refund.
9. **Copy.** Update the pricing page only once the plans do what it says.

Keep test and live keys in separate environments, and never expose the key secret or the
webhook secret through a `NEXT_PUBLIC_*` variable.
