This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## CREEM earnings

The **Earnings** page reads CREEM transactions on the web server when opened or refreshed. It uses the existing Supabase sign-in and shows store-wide results to the approved users.

Set these in an ignored `web/.env.local` for local development. For a container deployment, pass them to the running web container and store the API key as a deployment secret.

| Variable | Value |
| --- | --- |
| `CREEM_API_KEY` | Server-side CREEM key with access to transaction search. |
| `CREEM_MODE` | `test` (default) or `live`. Use the key for that environment. |
| `CREEM_EARNINGS_USER_IDS` | Comma-separated UUIDs of approved users from Supabase Authentication → Users. An empty list disables access. |
| `CREEM_PRODUCT_ID` | Optional product ID. Set it if the store also processes sales for products outside DigiShelf. |

Totals group currencies separately and use customer payments after refunds and chargebacks. They include sales tax collected at checkout and are calculated before fees and payout adjustments. Recent activity shows the 15 latest transactions returned by CREEM.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
