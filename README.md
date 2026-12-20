# 🃏 Twenty-Eight (28) — Royal Casino Multiplayer Edition

A modern, high-performance web and mobile implementation of the classic South Asian trick-taking card game **Twenty-Eight (28)**, featuring real-time peer-to-peer multiplayer, local partnership bots, authentic rules, and bilingual localization (English & Hindi).

Powered by **WebRTC DataChannels (PeerJS)**, **Vercel Serverless Python Backend**, and procedural **Web Audio API** sound synthesis, this game connects up to 4 players worldwide through room codes and invite links.

![Deployment](https://img.shields.io/badge/Deploy-Vercel-000000?style=for-the-badge&logo=Vercel)
![Multiplayer](https://img.shields.io/badge/Multiplayer-WebRTC%20P2P-38BDF8?style=for-the-badge)
![AI Engine](https://img.shields.io/badge/AI%20Engine-Python%20Serverless-F59E0B?style=for-the-badge&logo=python)
![Bilingual](https://img.shields.io/badge/Language-English%20%7C%20%E0%A4%B9%E0%A4%BF%E0%A4%A8%E0%A5%8D%E0%A4%A6%E0%A5%80-10B981?style=for-the-badge)
![Platform](https://img.shields.io/badge/Mobile-Native%20PWA%20Ready-22C55E?style=for-the-badge)

---

## Royal Casino 4.3

![Royal Casino lobby](docs/royal-casino.png)

Choose **Play vs AI** for an immediate solo game. Local bots sample hidden hands consistent with observed voids, compare legal plays on the same deals and use double-dummy search after trump is revealed with up to four cards left per seat. The search gives extra weight to making or breaking the contract. Hard mode samples more deals and has a larger time budget.

Online bot advice is optional in Settings. It sends the bot hand and game context to the server for bidding, trump and play decisions. The post-round recap is separate and still attempts the server when available.

Use number keys 1–8 for hand positions, R to reveal and B to pass. The auction has a second range for higher bids. The lobby includes the rules in English and Hindi.

### Local checks

Run these commands from the project root. The browser checks need Python, Playwright and Google Chrome.

- `node --test tests/bots.test.mjs` checks the engine and bots on Node 22.12+.
- `python tests/table_ui.py` checks table layouts, the auction, card controls and offline feedback across phone and laptop sizes.
- `python tests/multiplayer_ui.py` runs a full round in five tabs with a seat swap, a spectator, a reconnect and a new deal. A local transport stands in for PeerJS. Live signaling and connectivity across networks need a separate check.

## ✨ Features

- **🌐 Worldwide Real-Time Multiplayer:**
  - Host a room with a five-character code or join by invitation.
  - Direct peer-to-peer WebRTC DataChannels: low latency, encrypted, and NAT-traversing.
  - One-click invite link copying & dynamic QR code generation for effortless mobile joining.
- **🧠 Humanlike AI Intelligence Backend:**
  - Powered by a Python serverless API (`/api/bid`, `/api/trump`, `/api/play`, `/api/deal`).
  - **Card Counting & Boss Tracking:** Dynamically identifies master cards (e.g. Jacks, or Nines when Jacks have fallen).
  - **Strategic Smearing:** AI partners feed point-bearing cards (10s, 9s, Aces) into tricks that your team is safely winning.
  - **Smart Ducking:** Conserves high cards and drops 0-point spot cards (7s and 8s) when opponents hold unbeatable tricks.
  - **Cheapest Winner Selection:** Wins tricks in 4th seat using the lowest card necessary to preserve key honors.
  - **Balanced Pacing:** Natural, deliberate decision delays (1.75s) for clear readability of every play and bid.
- **👑 Authentic Twenty-Eight (28) Rules:**
  - Standard 32-card deck (J, 9, A, 10, K, Q, 8, 7 across 4 suits) totaling **28 card points**.
  - **Phase 1 (4-card Deal) & Auction:** Interactive bidding from 16 up to 28, with full pass tracking and partner indicators.
  - **0-Point Hand Reshuffle (Re-deal):** Provision to request an immediate reshuffle if dealt 0 total points across your initial 4 cards.
  - **Secret Trump Selection:** Winning bidder locks in their secret trump suit before the second deal.
  - **Phase 2 (Second 4-card Deal):** 8 cards total per player.
  - **Strict Trump Reveal Mechanics:** Follow-suit rules strictly enforced; trump can only be revealed when void in the led suit (and cannot be opened by the trick leader).
  - **Royal K-Q Pair Declaration:** Declarable by players holding King and Queen of the trump suit ($\pm 4$ target adjustment).
  - Authentic Game Points penalty and reward scoring system.
- **🌐 Bilingual Localization (English & हिन्दी):**
  - Instant one-tap switching between English and Hindi for all cards, HUD elements, bidding modals, and logs.
- **📱 Responsive Mobile-First Design:**
  - Clustered center trick table perfectly contained within the circular casino arena.
  - Dynamic dense-hand fan scaling for narrow mobile screens ensuring cards never clip outside viewport boundaries.
  - Dynamic glowing HUD indicator showing the current trick leader and winning team in real time.
- **🔊 Procedural Web Audio:**
  - Procedural Web Audio API sound synthesis (deal whoosh, card play, trick chime, victory fanfare) without heavy external assets.
- **🎨 Custom Casino Themes:**
  - Royal Emerald Green
  - Midnight Sapphire Blue
  - Crimson Velvet Casino

---

## 🎴 Card Values & Ranking

Total points in the 32-card deck = **28 PTS**

| Rank | Card Points | Power Ranking |
| :--- | :---: | :---: |
| **Jack (J)** | **3 PTS** | 1st (Highest) |
| **Nine (9)** | **2 PTS** | 2nd |
| **Ace (A)** | **1 PT** | 3rd |
| **Ten (10)** | **1 PT** | 4th |
| **King (K)** | 0 PTS | 5th |
| **Queen (Q)** | 0 PTS | 6th |
| **Eight (8)** | 0 PTS | 7th |
| **Seven (7)** | 0 PTS | 8th (Lowest) |

---

## 🚀 Running Locally

1. **Clone the repository:**
   ```bash
   git clone https://github.com/prabhav22-stack/twenty-eight-game.git
   cd twenty-eight-game
   ```

2. **Run a local server:**
   - Using Python built-in server:
     ```bash
     python -m http.server 8000
     ```
   - Or using Node/npx:
     ```bash
     npx serve .
     ```

3. Open your browser at `http://localhost:8000`.

---

## ⚡ Deployment on Vercel

The application is pre-configured with `vercel.json` and serverless Python API handlers under `/api`:

1. Push or fork this repository to GitHub.
2. Link your repository in [Vercel](https://vercel.com).
3. Root Directory: `./` (Vercel automatically detects the static frontend and Python serverless functions).
4. Click **Deploy**!

---

## 📱 How to Play

1. **Play solo** — Choose a difficulty and tap **Play vs AI**.
2. **Host** — Tap **Host room** and share the code, invite link or QR code. Players can request a partner change in the lobby. Tap **Start match** when ready. Bots fill open seats. Keep the host tab open for the duration of the match.
3. **Join or watch** — Open an invite or choose **Join room** and enter the code. Choose **Join as a spectator** to watch without taking a seat. If all seats are taken, choose **Watch match**.
4. **Review a trick** — Open the log or tap the last trick to see all four cards. In fixed compass view, your own hand stays at the bottom.
5. **Reconnect** — If you lose the connection, let the game retry. You can also reopen the game in the same browser and use the saved seat while the host is still online.

---

## 📜 License
MIT License. Created for the Twenty-Eight card game community.
