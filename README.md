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

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.


## Staging road-routing providers

Admin selects the active road-routing provider from **Admin → Transport pricing**. Supported providers are:

- **OpenRouteService** (default for new staging pricing configurations): set the server-only `OPENROUTESERVICE_API_KEY` environment variable.
- **Google Maps Routes API**: set the server-only `GOOGLE_MAPS_ROUTES_API_KEY` environment variable and enable the Routes API for the associated Google Cloud project.

Only the selected provider is called. There is no silent provider fallback: if its key is missing or its service is unavailable, route calculation fails with an actionable error. Keep both keys server-side; never use a `NEXT_PUBLIC_*` variable or commit credentials. Changing the selected provider publishes a new transport-pricing version. Previously saved shipment route snapshots remain immutable, and a shipment must be recalculated with the newly selected provider before quotation preparation.

Both providers return driving-road distance in metres bound to the exact shipment PUDO endpoint references. The transport pricing formula is provider-independent. Address endpoints remain blocked until authoritative address-to-operational-point mapping is implemented.
