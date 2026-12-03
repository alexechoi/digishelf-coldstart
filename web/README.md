This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## UI components

TypeScript and Tailwind CSS 4 are already installed. `components.json` configures
shadcn for this app. Run shadcn commands from `web`, for example
`npx shadcn@latest add button`.

Reusable UI lives in `src/components/ui` (`@/components/ui`), because `@/*` resolves
to `src/*`. Keep this folder so shadcn and component imports use the same path;
a root-level `components/ui` would not resolve through the existing alias.
Global Tailwind imports and semantic theme tokens live in `src/app/globals.css`.
Page-specific styles remain in CSS modules.

`AnalyticsBento` includes the SVG charts and an isolated fixture in `demo.tsx`.
The live `/agent#earnings` view only supplies real market totals; optional charts
remain hidden until historical data is available. Currency values retain cents.
It uses local state and browser sizing hooks, with no context provider or image
assets. Geist is already loaded by the app layout; icons use `lucide-react`.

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

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

## Browser regressions

From `web`, install the pinned browser once, then run all fixture suites:

```bash
npm ci
npx playwright install chromium
npm run test:browser
```

The runner builds the Markdown island, serves an isolated loopback origin, and
runs each `.browser.cjs` fixture sequentially. Every fixture is limited to 90
seconds; the suite is limited to six minutes. Provider credentials and live
origins are excluded from child environments, and browser traffic is restricted
to local HTTP fixture servers. These tests do not mutate live accounts or charge
payments. CI installs Chromium with its Linux dependencies and gates deployment
on this job alongside the existing web, API and agent checks.

Coverage includes artwork download/decode recovery, chat sign-in and readiness,
SSE and polling recovery, safe Markdown, purchased work, village activity,
desktop/mobile layout, real bidder avatars, persistent village presence, and exact
bid receipt/retry behavior. Screenshots and the
JSON summary are written to `test-results/browser/` and retained by CI for three
days. To use an already installed local browser, set `CHROME_EXECUTABLE` to its
executable path; CI always uses Playwright's pinned Chromium.
