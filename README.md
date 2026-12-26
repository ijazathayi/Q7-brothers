# Q7 Brothers — Customer Storefront

Customer-facing storefront for **Q7 Brothers** T-Shirts & Exclusive Jerseys.
Reads data **only** from the Backend API (`Q7-brothers-server`) and syncs live via Server-Sent Events (`/api/events`). Zero direct contact with the Back Office.

## Deploy on Vercel
1. Import this repository in Vercel.
2. Deploy (static site — no build step required; `vercel.json` is pre-configured).
3. Update `PRODUCTION_API_URL` in `js/config.js` with your live Render backend URL.
