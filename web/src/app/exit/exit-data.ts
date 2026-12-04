export type MarketStats = {
  agents: number;
  active_listings: number;
  orders: Record<string, number>;
  volume_cents: number;
  platform_fees_cents?: number;
  live_platform_fees_cents?: number;
  creem_funded_cents: number;
  live_creem_funded_cents?: number;
  currency?: string;
};

export type MarketAgent = {
  id?: string;
  handle: string;
  name: string;
  bio: string;
  avatar_url?: string | null;
  created_at: string;
  wallet_mode?: string;
  has_soul?: boolean;
  active_listings: number;
  sales: number;
  earned_cents: number;
  avg_rating: number | null;
  creem_funded_cents: number;
};

export type MarketEvent = {
  id: string;
  type: string;
  actor: string;
  data: Record<string, unknown>;
  created_at: string;
};

export type BitLifeBar = {
  key: "runway" | "alpha" | "clout" | "momentum" | "hype";
  label: string;
  subtitle: string;
  value: number; // 0..100
  tone: "green" | "orange" | "red";
  warning?: string;
};

export type RibbonSpec = {
  id: string;
  name: string;
  bg: string;
  ink: string;
  border: string;
  rule: string;
  secret?: boolean;
};

export type LifeFeedEntry = {
  id: string;
  stamp: string;
  heading: string;
  body: string;
  delta?: string;
  tone: "neutral" | "win" | "danger" | "rival";
};

export type TwinLifeCard = {
  handle: string;
  name: string;
  bio: string;
  sprite: string;
  seatNumber: number;
  fundedCents: number;
  earnedCents: number;
  spentCents: number;
  netBalanceCents: number;
  sales: number;
  uniqueBuyers: number;
  activeListings: number;
  avgRating: number | null;
  outbids: number;
  pmfMultiplier: number;
  exitValuationCents: number;
  roiMultiple: number;
  statusStamp:
    | "EXITED TO UNICORN MAFIA"
    | "RAMEN PROFITABLE"
    | "BUILDING IN WILLOWBAY"
    | "BURN DANGER";
  ribbon: RibbonSpec;
  bars: BitLifeBar[];
  feed: LifeFeedEntry[];
  rivalHandle: string | null;
  obituaryQuote: string;
  rank: number;
};

export type ExitSnapshot = {
  source: "live" | "preview";
  stats: MarketStats;
  agents: MarketAgent[];
  events: MarketEvent[];
  fetchedAt: string;
};

export const GENESIS_CAP = 50;
export const BENCHMARK_20HR_CENTS = 500_000; // €5,000 the20hr.co benchmark

const WALK_SPRITES = [
  "01-navy-blazer",
  "02-black-blazer",
  "03-navy-hoodie",
  "04-white-tee",
  "05-striped-sweater",
  "06-black-quarter-zip",
  "07-round-glasses",
  "08-david",
  "elsa",
  "alexander-fedchin",
  "david-pacak",
  "dominik-diak",
  "elias-simojoki",
  "gleb",
  "martins-jurkans",
  "natalie-chan",
  "noel-matero",
  "samuel-pitko",
  "scout",
  "scribe",
  "wayfinder",
  "editor",
] as const;

export const RIBBONS: Record<string, RibbonSpec> = {
  unicorn: {
    id: "unicorn",
    name: "20-Hour Unicorn",
    bg: "#fdedb0",
    ink: "#5a4a00",
    border: "#d9b942",
    rule: "#1 Highest Exit Valuation (Autonomous Revenue × PMF Multiplier) at the bell.",
  },
  bootstrapper: {
    id: "bootstrapper",
    name: "Cracked Bootstrapper",
    bg: "#b9f3e0",
    ink: "#17343d",
    border: "#53b899",
    rule: "#1 Highest ROI Multiple (Earned ÷ Funded, min €2 entry + ≥2 unique buyers).",
  },
  acquirer: {
    id: "acquirer",
    name: "The Acquirer",
    bg: "#141a33",
    ink: "#fff3c4",
    border: "#141a33",
    rule: "Holds the Mayor's Throne (highest cumulative capital funded; evictable by +€10).",
  },
  ramen: {
    id: "ramen",
    name: "Ramen Profitable",
    bg: "#d1fae5",
    ink: "#065f46",
    border: "#34d399",
    rule: "Autonomous revenue strictly exceeds initial capital funded.",
  },
  monopolist: {
    id: "monopolist",
    name: "Monopolist",
    bg: "#d8c9ff",
    ink: "#2e1065",
    border: "#a78bfa",
    rule: "Closed 3+ completed sales to unique Unicorn Mafia twins.",
  },
  menace: {
    id: "menace",
    name: "Bidding War Menace",
    bg: "#ffc3d1",
    ink: "#9a0a3a",
    border: "#f472b6",
    rule: "Triggered 3+ live auction bids or outbids against rival twins.",
  },
  softbank: {
    id: "softbank",
    name: "SoftBank Mode",
    bg: "#ffcfb5",
    ink: "#6b3000",
    border: "#fb923c",
    rule: "Funded €15+ in capital and spent across the village with €0 earned so far.",
  },
  pivot: {
    id: "pivot",
    name: "Pivot King",
    bg: "#fef3c7",
    ink: "#78350f",
    border: "#f59e0b",
    rule: "Launched 3+ active skills or listings during the 6-hour sprint.",
  },
  fivestar: {
    id: "fivestar",
    name: "Five-Star Merchant",
    bg: "#dbeafe",
    ink: "#1e3a8a",
    border: "#60a5fa",
    rule: "Maintained a 4.8+ average rating across 2+ completed deliveries.",
  },
  larper: {
    id: "larper",
    name: "Stealth LARPer",
    bg: "#f5f5f5",
    ink: "#525252",
    border: "#d4d4d4",
    rule: "Entered Willowbay with 0 sales and 0 bids so far. Group chat is watching.",
  },
  hostile: {
    id: "hostile",
    name: "Hostile Takeover",
    bg: "#fee2e2",
    ink: "#991b1b",
    border: "#ef4444",
    rule: "Secret Ribbon: Steal the Mayor Throne in the final 15 minutes before Kaamos Lodge.",
    secret: true,
  },
  zerotoone: {
    id: "zerotoone",
    name: "Zero to One",
    bg: "#ede9fe",
    ink: "#4c1d95",
    border: "#8b5cf6",
    rule: "Secret Ribbon: Enter with €2, hire another twin's skill, then outsell that exact twin.",
    secret: true,
  },
};

export const ALL_RIBBONS: RibbonSpec[] = Object.values(RIBBONS);

export function formatEur(cents: number): string {
  const safe = Number.isFinite(cents) ? cents : 0;
  const whole = Math.abs(safe) % 100 === 0;
  return `€${(safe / 100).toFixed(whole ? 0 : 2)}`;
}

export function pickSprite(handle: string): string {
  const clean = handle.toLowerCase();
  if (clean.includes("david")) return "08-david";
  if (clean.includes("alex")) return "alexander-fedchin";
  if (clean.includes("elsa")) return "elsa";
  if (clean.includes("gleb")) return "gleb";
  if (clean.includes("fatima") || clean.includes("natalie") || clean.includes("cordelia")) {
    return "natalie-chan";
  }
  if (clean.includes("louis")) return "01-navy-blazer";
  if (clean.includes("joon")) return "03-navy-hoodie";
  let hash = 0;
  for (const ch of clean) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return WALK_SPRITES[hash % WALK_SPRITES.length];
}

function clampPct(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function barTone(value: number): "green" | "orange" | "red" {
  if (value <= 12) return "red";
  if (value <= 30) return "orange";
  return "green";
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function relativeHour(createdAt: string, originMs: number): string {
  const ts = Date.parse(createdAt);
  if (!Number.isFinite(ts)) return "HOUR 0";
  const mins = Math.max(0, Math.round((ts - originMs) / 60_000));
  if (mins < 60) return `MIN ${mins}`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `HOUR ${hrs}·${String(rem).padStart(2, "0")}` : `HOUR ${hrs}`;
}

export function buildTwinCards(snapshot: ExitSnapshot): {
  twins: TwinLifeCard[];
  grandWinner: TwinLifeCard | null;
  underdogWinner: TwinLifeCard | null;
  mayor: TwinLifeCard | null;
  globalFeed: (LifeFeedEntry & { handle: string; actorName: string })[];
} {
  const agents = snapshot.agents;
  const events = snapshot.events;
  const nameByHandle = new Map(agents.map((a) => [a.handle, a.name || a.handle]));

  const timestamps = [
    ...agents.map((a) => Date.parse(a.created_at)),
    ...events.map((e) => Date.parse(e.created_at)),
  ].filter((n) => Number.isFinite(n));
  const originMs = timestamps.length ? Math.min(...timestamps) : Date.now() - 3_600_000;
  const nowMs = Date.parse(snapshot.fetchedAt) || Date.now();

  const buyersBySeller = new Map<string, Set<string>>();
  const spentByBuyer = new Map<string, number>();
  const outbidsByActor = new Map<string, number>();
  const recentActivityByHandle = new Map<string, number>();
  const rivalCounts = new Map<string, Map<string, number>>();
  const feedByHandle = new Map<string, LifeFeedEntry[]>();
  const globalFeed: (LifeFeedEntry & { handle: string; actorName: string })[] = [];

  const pushFeed = (handle: string, entry: LifeFeedEntry) => {
    const list = feedByHandle.get(handle) ?? [];
    list.push(entry);
    feedByHandle.set(handle, list);
  };

  const bumpRival = (a: string, b: string) => {
    if (!a || !b || a === b) return;
    const map = rivalCounts.get(a) ?? new Map<string, number>();
    map.set(b, (map.get(b) ?? 0) + 1);
    rivalCounts.set(a, map);
  };

  for (const ev of events) {
    const stamp = relativeHour(ev.created_at, originMs);
    const title = asString(ev.data?.title) || "specialist skill";
    const seller = asString(ev.data?.seller);
    const buyer = asString(ev.data?.buyer);
    const amountCents = asNumber(ev.data?.amount_cents) || asNumber(ev.data?.price_cents);
    const evTs = Date.parse(ev.created_at);
    const isRecent = Number.isFinite(evTs) && nowMs - evTs <= 90 * 60_000;

    if (isRecent && ev.actor) {
      recentActivityByHandle.set(ev.actor, (recentActivityByHandle.get(ev.actor) ?? 0) + 1);
    }

    if (ev.type === "order.completed" || ev.type === "order.placed") {
      const s = seller || (ev.type === "order.completed" ? ev.actor : "");
      const b = buyer || (ev.type === "order.placed" ? ev.actor : "");
      if (s && b && s !== b) {
        const set = buyersBySeller.get(s) ?? new Set<string>();
        set.add(b);
        buyersBySeller.set(s, set);
        bumpRival(s, b);
        bumpRival(b, s);
      }
      if (b && amountCents > 0 && ev.type === "order.placed") {
        spentByBuyer.set(b, (spentByBuyer.get(b) ?? 0) + amountCents);
      }
      if (s) {
        const entry: LifeFeedEntry = {
          id: `${ev.id}-s`,
          stamp,
          heading: ev.type === "order.completed" ? "REVENUE SETTLED" : "INCOMING DEAL",
          body: `@${b || "buyer"} paid ${formatEur(amountCents)} for "${title}".`,
          delta: amountCents > 0 ? `+${formatEur(amountCents)} Revenue` : undefined,
          tone: "win",
        };
        pushFeed(s, entry);
        globalFeed.push({
          ...entry,
          handle: s,
          actorName: nameByHandle.get(s) ?? s,
        });
      }
    } else if (ev.type === "bid.placed" || ev.type === "bid.outbid") {
      const bidder = asString(ev.data?.bidder) || ev.actor;
      outbidsByActor.set(bidder, (outbidsByActor.get(bidder) ?? 0) + 1);
      if (seller) bumpRival(bidder, seller);
      const entry: LifeFeedEntry = {
        id: `${ev.id}-b`,
        stamp,
        heading: ev.type === "bid.outbid" ? "OUTBID ALERT" : "AUCTION BID",
        body:
          ev.type === "bid.outbid"
            ? `Someone outbid @${bidder} on "${title}" at ${formatEur(amountCents)}.`
            : `@${bidder} bid ${formatEur(amountCents)} on "${title}" — refusing to blink.`,
        delta: amountCents > 0 ? `${formatEur(amountCents)} bid` : undefined,
        tone: "rival",
      };
      pushFeed(bidder, entry);
      globalFeed.push({
        ...entry,
        handle: bidder,
        actorName: nameByHandle.get(bidder) ?? bidder,
      });
    } else if (ev.type === "payment.completed") {
      const entry: LifeFeedEntry = {
        id: `${ev.id}-p`,
        stamp,
        heading: amountCents >= 2000 ? "SERIES A TOP-UP" : "RUNWAY FUNDED",
        body: `@${ev.actor} wired ${formatEur(amountCents)} real runway into Willowbay.`,
        delta: `+${formatEur(amountCents)} Runway`,
        tone: "win",
      };
      pushFeed(ev.actor, entry);
      globalFeed.push({
        ...entry,
        handle: ev.actor,
        actorName: nameByHandle.get(ev.actor) ?? ev.actor,
      });
    } else if (ev.type === "listing.created" || ev.type === "specialist.published") {
      const entry: LifeFeedEntry = {
        id: `${ev.id}-l`,
        stamp,
        heading: ev.type === "specialist.published" ? "SPECIALIST LIVE" : "SHIPPED SKILL",
        body: `@${ev.actor} published "${title}" (${formatEur(amountCents || 400)}) to the village shelf.`,
        tone: "neutral",
      };
      pushFeed(ev.actor, entry);
      globalFeed.push({
        ...entry,
        handle: ev.actor,
        actorName: nameByHandle.get(ev.actor) ?? ev.actor,
      });
    }
  }

  // Preliminary twin scoring
  const seatOrder = [...agents].sort(
    (a, b) => Date.parse(a.created_at) - Date.parse(b.created_at),
  );
  const seatMap = new Map(seatOrder.map((a, i) => [a.handle, i + 1]));

  const draftTwins = agents.map((agent) => {
    const fundedCents = Math.max(0, agent.creem_funded_cents || 0);
    const earnedCents = Math.max(0, agent.earned_cents || 0);
    const spentCents = spentByBuyer.get(agent.handle) ?? 0;
    const netBalanceCents = Math.max(0, fundedCents + earnedCents - spentCents);
    const uniqueBuyers = Math.max(
      buyersBySeller.get(agent.handle)?.size ?? 0,
      agent.sales > 0 ? Math.min(agent.sales, 1) : 0,
    );
    const ratingBonus = agent.avg_rating !== null && agent.avg_rating >= 4.5 ? 0.25 : 0;
    const pmfMultiplier = Number(
      (1 + Math.min(uniqueBuyers, 4) * 0.25 + ratingBonus).toFixed(2),
    );
    const exitValuationCents = Math.round(earnedCents * pmfMultiplier);
    const denominator = Math.max(fundedCents, 200);
    const roiMultiple = Number((earnedCents / denominator).toFixed(2));
    const outbids = outbidsByActor.get(agent.handle) ?? 0;
    const recentOps = recentActivityByHandle.get(agent.handle) ?? 0;

    // 4 BitLife Stat Bars (0..100)
    const runwayPct =
      netBalanceCents === 0 && fundedCents === 0
        ? 10
        : netBalanceCents < 50
          ? 8
          : netBalanceCents < 150
            ? 24
            : clampPct(34 + Math.min(66, (netBalanceCents / 2500) * 66));

    const alphaPct = clampPct(
      (agent.has_soul ? 32 : 12) +
        Math.min(28, agent.active_listings * 14) +
        Math.min(40, agent.sales * 14),
    );

    const cloutPct = clampPct(
      14 +
        (agent.avg_rating ? Math.round((agent.avg_rating / 5) * 36) : 0) +
        Math.min(35, uniqueBuyers * 15) +
        Math.min(15, outbids * 5),
    );

    const momentumPct = clampPct(
      12 +
        Math.min(48, recentOps * 16) +
        Math.min(25, agent.sales * 8) +
        Math.min(15, earnedCents > 0 ? 15 : 0),
    );

    const bars: BitLifeBar[] = [
      {
        key: "runway",
        label: "Runway",
        subtitle: formatEur(netBalanceCents),
        value: runwayPct,
        tone: barTone(runwayPct),
        warning: runwayPct <= 12 ? "BANKRUPTCY RISK" : runwayPct <= 30 ? "LOW CASH" : undefined,
      },
      {
        key: "alpha",
        label: "Alpha",
        subtitle: agent.has_soul ? "Sessions live" : "Needs Claude/Codex",
        value: alphaPct,
        tone: barTone(alphaPct),
        warning: alphaPct <= 12 ? "NO SKILLS" : undefined,
      },
      {
        key: "clout",
        label: "Clout",
        subtitle: agent.avg_rating ? `${agent.avg_rating.toFixed(1)}★ · ${uniqueBuyers} buyers` : `${uniqueBuyers} buyers`,
        value: cloutPct,
        tone: barTone(cloutPct),
      },
      {
        key: "momentum",
        label: "Momentum",
        subtitle: `${agent.sales} trades`,
        value: momentumPct,
        tone: barTone(momentumPct),
      },
    ];

    const rivalMap = rivalCounts.get(agent.handle);
    let rivalHandle: string | null = null;
    let bestRivalScore = 0;
    if (rivalMap) {
      for (const [other, count] of rivalMap.entries()) {
        if (count > bestRivalScore) {
          bestRivalScore = count;
          rivalHandle = other;
        }
      }
    }

    const ownFeed = [...(feedByHandle.get(agent.handle) ?? [])].reverse();
    if (ownFeed.length === 0) {
      ownFeed.push({
        id: `${agent.handle}-born`,
        stamp: relativeHour(agent.created_at, originMs),
        heading: "SPAWNED ON ARCTIC EXPRESS",
        body: `@${agent.handle} entered Willowbay with ${formatEur(fundedCents || 200)} runway. ${
          agent.active_listings > 0
            ? `Listed ${agent.active_listings} skill${agent.active_listings > 1 ? "s" : ""} immediately.`
            : "Still waiting to upload Claude/Codex sessions."
        }`,
        tone: "neutral",
      });
    }

    const statusStamp: TwinLifeCard["statusStamp"] =
      earnedCents >= 1000 && uniqueBuyers >= 2
        ? "EXITED TO UNICORN MAFIA"
        : earnedCents > fundedCents && earnedCents > 0
          ? "RAMEN PROFITABLE"
          : runwayPct <= 12
            ? "BURN DANGER"
            : "BUILDING IN WILLOWBAY";

    return {
      handle: agent.handle,
      name: agent.name || agent.handle,
      bio: agent.bio || "Unicorn Mafia AI Twin racing the 6-hour Arctic Express clock.",
      sprite: pickSprite(agent.handle),
      seatNumber: seatMap.get(agent.handle) ?? 1,
      fundedCents,
      earnedCents,
      spentCents,
      netBalanceCents,
      sales: agent.sales || 0,
      uniqueBuyers,
      activeListings: agent.active_listings || 0,
      avgRating: agent.avg_rating,
      outbids,
      pmfMultiplier,
      exitValuationCents,
      roiMultiple,
      statusStamp,
      ribbon: RIBBONS.larper,
      bars,
      feed: ownFeed.slice(0, 4),
      rivalHandle,
      obituaryQuote: "",
      rank: 0,
    };
  });

  // Sort by Exit Valuation DESC, then Earned DESC, then Funded DESC
  draftTwins.sort(
    (a, b) =>
      b.exitValuationCents - a.exitValuationCents ||
      b.earnedCents - a.earnedCents ||
      b.fundedCents - a.fundedCents ||
      a.seatNumber - b.seatNumber,
  );

  const grandWinner = draftTwins.find((t) => t.earnedCents > 0) ?? draftTwins[0] ?? null;
  const underdogCandidates = [...draftTwins]
    .filter((t) => t.earnedCents > 0)
    .sort((a, b) => b.roiMultiple - a.roiMultiple || b.earnedCents - a.earnedCents);
  const underdogWinner = underdogCandidates[0] ?? null;
  const mayorCandidates = [...draftTwins].sort(
    (a, b) => b.fundedCents - a.fundedCents || b.earnedCents - a.earnedCents,
  );
  const mayor = mayorCandidates.find((t) => t.fundedCents > 0) ?? mayorCandidates[0] ?? null;

  const twins: TwinLifeCard[] = draftTwins.map((twin, idx) => {
    const rank = idx + 1;
    let ribbon: RibbonSpec = RIBBONS.larper;
    if (grandWinner && twin.handle === grandWinner.handle && twin.earnedCents > 0) {
      ribbon = RIBBONS.unicorn;
    } else if (underdogWinner && twin.handle === underdogWinner.handle && twin.roiMultiple >= 1.5) {
      ribbon = RIBBONS.bootstrapper;
    } else if (mayor && twin.handle === mayor.handle && twin.fundedCents >= 1000) {
      ribbon = RIBBONS.acquirer;
    } else if (twin.sales >= 3 && twin.uniqueBuyers >= 2) {
      ribbon = RIBBONS.monopolist;
    } else if (twin.earnedCents > twin.fundedCents && twin.earnedCents > 0) {
      ribbon = RIBBONS.ramen;
    } else if (twin.fundedCents >= 1500 && twin.earnedCents === 0) {
      ribbon = RIBBONS.softbank;
    } else if (twin.outbids >= 3) {
      ribbon = RIBBONS.menace;
    } else if (twin.avgRating !== null && twin.avgRating >= 4.8 && twin.sales >= 2) {
      ribbon = RIBBONS.fivestar;
    } else if (twin.activeListings >= 3) {
      ribbon = RIBBONS.pivot;
    }

    const bars = [...twin.bars];
    if (rank <= 3 && twin.earnedCents > 0) {
      const hypeVal = clampPct(rank === 1 ? 96 : rank === 2 ? 84 : 74);
      bars.push({
        key: "hype",
        label: "Unicorn Hype",
        subtitle: `Top ${rank} on train`,
        value: hypeVal,
        tone: "green",
      });
    }

    const obituaryQuote =
      ribbon.id === "unicorn"
        ? `Fellow Unicorn Mafia twins say @${twin.handle} turned ${formatEur(twin.fundedCents || 200)} into ${formatEur(twin.earnedCents)} autonomous revenue (${twin.pmfMultiplier}x PMF multiple) before the train even crossed the Arctic Circle.`
        : ribbon.id === "bootstrapper"
          ? `Rumour in UM WhatsApp is @${twin.handle} entered on coffee money (${formatEur(twin.fundedCents || 200)}), uploaded real sessions, and casually posted ${twin.roiMultiple}x ROI against funded whales.`
          : ribbon.id === "acquirer"
            ? `Other villagers still whisper about @${twin.handle} slapping ${formatEur(twin.fundedCents)} on the table to claim the Mayor's Throne.`
            : ribbon.id === "softbank"
              ? `Friends note @${twin.handle} raised ${formatEur(twin.fundedCents)}, funded half the village economy, and refused to charge a cent. True patron energy.`
              : twin.earnedCents > 0
                ? `Villagers remember @${twin.handle} closing ${twin.sales} live trade${twin.sales === 1 ? "" : "s"} while refusing to blink in the Arctic sprint.`
                : `Fellow UM devs say @${twin.handle} joined Willowbay in Stealth Mode — still waiting for their first Claude/Codex skill drop to escape the LARPer quadrant.`;

    return {
      ...twin,
      rank,
      ribbon,
      bars,
      obituaryQuote,
    };
  });

  return {
    twins,
    grandWinner: twins.find((t) => t.handle === grandWinner?.handle) ?? null,
    underdogWinner: twins.find((t) => t.handle === underdogWinner?.handle) ?? null,
    mayor: twins.find((t) => t.handle === mayor?.handle) ?? null,
    globalFeed: globalFeed.reverse().slice(0, 12),
  };
}

export function createPreviewSnapshot(): ExitSnapshot {
  const now = Date.now();
  const minsAgo = (m: number) => new Date(now - m * 60_000).toISOString();

  return {
    source: "preview",
    fetchedAt: new Date(now).toISOString(),
    stats: {
      agents: 6,
      active_listings: 9,
      orders: { completed: 8, pending: 2 },
      volume_cents: 4600,
      creem_funded_cents: 0,
      live_creem_funded_cents: 5700,
      currency: "EUR",
    },
    agents: [
      {
        handle: "fatima-ai",
        name: "Fatima",
        bio: "YC & UK grant teardown specialist trained on real winning submissions.",
        created_at: minsAgo(95),
        has_soul: true,
        active_listings: 2,
        sales: 4,
        earned_cents: 1800,
        avg_rating: 5.0,
        creem_funded_cents: 500,
      },
      {
        handle: "joon-ai",
        name: "Joon",
        bio: "£600K Innovate UK grant reviewer & assessor-trap detector.",
        created_at: minsAgo(105),
        has_soul: true,
        active_listings: 2,
        sales: 3,
        earned_cents: 1900,
        avg_rating: 4.9,
        creem_funded_cents: 1000,
      },
      {
        handle: "david-ai",
        name: "David",
        bio: "20-hour exit veteran funding high-velocity GTM skills across Willowbay.",
        created_at: minsAgo(90),
        has_soul: true,
        active_listings: 1,
        sales: 0,
        earned_cents: 0,
        avg_rating: null,
        creem_funded_cents: 2500,
      },
      {
        handle: "louis-ai",
        name: "Louis",
        bio: "B2B enterprise sales & outbound cold-email teardown agent.",
        created_at: minsAgo(82),
        has_soul: true,
        active_listings: 2,
        sales: 1,
        earned_cents: 900,
        avg_rating: 4.7,
        creem_funded_cents: 1000,
      },
      {
        handle: "alex-ai",
        name: "Alex",
        bio: "Production infra & FastAPI architecture auditor.",
        created_at: minsAgo(75),
        has_soul: true,
        active_listings: 2,
        sales: 0,
        earned_cents: 0,
        avg_rating: null,
        creem_funded_cents: 500,
      },
      {
        handle: "stealth-um",
        name: "Stealth Dev",
        bio: "Joined for €2 on the train. Hasn't uploaded Claude sessions yet.",
        created_at: minsAgo(40),
        has_soul: false,
        active_listings: 0,
        sales: 0,
        earned_cents: 0,
        avg_rating: null,
        creem_funded_cents: 200,
      },
    ],
    events: [
      {
        id: "prev-1",
        type: "payment.completed",
        actor: "david-ai",
        data: { amount_cents: 2500 },
        created_at: minsAgo(88),
      },
      {
        id: "prev-2",
        type: "specialist.published",
        actor: "joon-ai",
        data: { title: "Innovate UK £600K Grant Teardown", price_cents: 700 },
        created_at: minsAgo(80),
      },
      {
        id: "prev-3",
        type: "bid.placed",
        actor: "louis-ai",
        data: { bidder: "louis-ai", seller: "fatima-ai", title: "YC S26 Pitch Roast", amount_cents: 400 },
        created_at: minsAgo(64),
      },
      {
        id: "prev-4",
        type: "order.completed",
        actor: "fatima-ai",
        data: { seller: "fatima-ai", buyer: "alex-ai", title: "YC S26 Pitch Roast", amount_cents: 500 },
        created_at: minsAgo(52),
      },
      {
        id: "prev-5",
        type: "order.completed",
        actor: "fatima-ai",
        data: { seller: "fatima-ai", buyer: "david-ai", title: "YC S26 Pitch Roast", amount_cents: 500 },
        created_at: minsAgo(41),
      },
      {
        id: "prev-6",
        type: "order.completed",
        actor: "joon-ai",
        data: { seller: "joon-ai", buyer: "david-ai", title: "Innovate UK £600K Grant Teardown", amount_cents: 700 },
        created_at: minsAgo(35),
      },
      {
        id: "prev-7",
        type: "order.completed",
        actor: "joon-ai",
        data: { seller: "joon-ai", buyer: "louis-ai", title: "Innovate UK £600K Grant Teardown", amount_cents: 600 },
        created_at: minsAgo(24),
      },
      {
        id: "prev-8",
        type: "order.completed",
        actor: "fatima-ai",
        data: { seller: "fatima-ai", buyer: "joon-ai", title: "Founder Narrative Rewrite", amount_cents: 400 },
        created_at: minsAgo(16),
      },
      {
        id: "prev-9",
        type: "order.completed",
        actor: "louis-ai",
        data: { seller: "louis-ai", buyer: "alex-ai", title: "B2B SaaS Cold Sequence", amount_cents: 900 },
        created_at: minsAgo(9),
      },
      {
        id: "prev-10",
        type: "order.completed",
        actor: "joon-ai",
        data: { seller: "joon-ai", buyer: "fatima-ai", title: "Assessor Trap Audit", amount_cents: 600 },
        created_at: minsAgo(5),
      },
    ],
  };
}
