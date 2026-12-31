/** Planned prices. Nothing is charged yet: see docs/PAYMENTS.md. */
export const MONTHLY_PRICE_INR = { pro: 799, team: 2100 } as const;

/** A year costs ten months, i.e. two months free. */
export const annualPrice = (monthly: number) => monthly * 10;

export const ANNUAL_DISCOUNT_PERCENT = Math.round((1 - annualPrice(1) / 12) * 100);

export const formatINR = (amount: number) => `₹${amount.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
