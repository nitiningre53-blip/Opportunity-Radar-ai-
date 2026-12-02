# Opportunity Radar

**Opportunity Radar** helps Indian college students discover **currently open** internships, hackathons, competitions, scholarships, fellowships, and open-source programs matched to their profile using live web data.

It combines **Google Gemini** (via `@google/genai`) for intent understanding, search triage, and opportunity extraction with **TinyFish Search & Fetch APIs** across 20 trusted Indian and global student platforms—streaming live progress to the UI over Server-Sent Events (SSE).

## Setup (4 Steps)

1. **Install dependencies**
   ```bash
   npm install
   ```

2. **Add your API keys to `.env.local`**
   Copy `.env.example` to `.env.local` (or edit `.env.local`) and fill in your keys:
   ```env
   TINYFISH_API_KEY=your_tinyfish_api_key_here
   GEMINI_API_KEY=your_gemini_api_key_here
   GEMINI_MODEL=gemini-3.8-flash
   ```

3. **Test all 20 trusted sources**
   ```bash
   npm run test:sources
   ```
   This fetches every source URL in `config/sources.ts` using TinyFish Fetch and prints a table of status (`ok`, `thin`, or `failed`), character count, and a 120-character preview.

4. **Start the dev server**
   ```bash
   npm run dev
   ```
   Open [http://localhost:3000](http://localhost:3000).

## Adding or Removing Sources

All 20 trusted sources live in [`config/sources.ts`](config/sources.ts). Each entry has:

```ts
{
  name: "Devfolio",
  url: "https://devfolio.co/hackathons",
  domain: "devfolio.co",
  category: "Hackathons", // Internships | Hackathons | Competitions | Scholarships | Fellowships | Open Source
  jsHeavy: false,
}
```

Add, edit, or remove entries in `TRUSTED_SOURCES` to customize which sites Opportunity Radar searches and fetches.

## Note on `jsHeavy` Sources

Sources marked `jsHeavy: true` (such as Unstop, Kaggle, DoraHacks, Hack2skill, and Buddy4Study) rely heavily on client-side JavaScript rendering and may return thin text (`< 500` characters) when fetched with the standard TinyFish Fetch API. They are flagged in `config/sources.ts` as candidates for the **TinyFish Agent API** in a future version.
