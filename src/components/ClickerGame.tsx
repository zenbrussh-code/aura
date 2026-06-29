import { useState, useEffect, useRef, useMemo } from "react";
import { supabase, type IslandRow } from "../lib/supabase";
import { getPhantom } from "../lib/phantom";

type UpgradeType = "click" | "auto" | "cursor";

interface Upgrade {
  id: string;
  name: string;
  type: UpgradeType;
  baseCost: number;
  power: number;
  icon: string;
  sprite?: [number, number]; // [col, row] in the 48px /79015.png sheet
}

const SPRITE_CELL = 48;
const SPRITE_SHEET_W = 1728;
const SPRITE_SHEET_H = 1776;

interface Pop {
  id: number;
  x: number;
  y: number;
  val: number;
  auto?: boolean;
}

interface RainDrop {
  x: number;
  y: number;
  size: number;
  speed: number;
  rot: number;
  rotSpeed: number;
  opacity: number;
}

const UPGRADES: Upgrade[] = [
  { id: "cursor",   name: "Cursor",       type: "cursor", baseCost: 15,        power: 0.1,   icon: "/cursor.png" },
  { id: "grandma",  name: "Degen",        type: "auto",   baseCost: 100,       power: 1,     icon: "", sprite: [25, 1] },
  { id: "farm",     name: "Gambler",      type: "auto",   baseCost: 1100,      power: 8,     icon: "", sprite: [26, 1] },
  { id: "mine",     name: "Trader",       type: "auto",   baseCost: 12000,     power: 47,    icon: "", sprite: [27, 1] },
  { id: "factory",  name: "Shiller",      type: "auto",   baseCost: 130000,    power: 260,   icon: "", sprite: [28, 1] },
  { id: "bank",     name: "Whale",        type: "auto",   baseCost: 1400000,   power: 1400,  icon: "", sprite: [29, 1] },
  { id: "temple",   name: "Influencer",   type: "auto",   baseCost: 20000000,  power: 7800,  icon: "", sprite: [30, 1] },
  { id: "wizard",   name: "NEET",         type: "auto",   baseCost: 330000000, power: 44000, icon: "", sprite: [31, 1] },
  { id: "shipment", name: "Hedge Fund",   type: "auto",   baseCost: 5100000000, power: 260000, icon: "", sprite: [32, 0] },
  { id: "alchemy",  name: "Market Maker", type: "auto",   baseCost: 75000000000, power: 1600000, icon: "", sprite: [33, 0] },
];

const CURSOR_INTERVAL_MS = 5000;
const ORBIT_RADIUS = 240;
const RAIN_COUNT = 28;
const DESIGN_W = 1920;
const DESIGN_H = 1080;

const costFor = (u: Upgrade, owned: number): number =>
  Math.floor(u.baseCost * Math.pow(1.15, owned));

const fmt = (n: number): string => {
  if (n < 1000) return Math.floor(n).toString();
  const units = ["K", "M", "B", "T", "Qa", "Qi"];
  let i = -1;
  while (n >= 1000 && i < units.length - 1) { n /= 1000; i++; }
  return n.toFixed(1) + units[i];
};

// like fmt but keeps 1 decimal for small fractional rates (CC-style CpS)
const fmtRate = (n: number): string => {
  if (n > 0 && n < 100) return Number.isInteger(n) ? n.toString() : n.toFixed(1);
  return fmt(n);
};

function makeDrop(w: number, h: number, startRandom = true): RainDrop {
  return {
    x: Math.random() * w,
    y: startRandom ? Math.random() * h - h : -40,
    size: 55 + Math.random() * 45,
    speed: 0.6 + Math.random() * 1.1,
    rot: Math.random() * Math.PI * 2,
    rotSpeed: (Math.random() - 0.5) * 0.025,
    opacity: 1,
  };
}

export default function ClickerGame() {
  const [coins, setCoins] = useState<number>(0);
  const [owned, setOwned] = useState<Record<string, number>>({});
  const [pops, setPops] = useState<Pop[]>([]);
  const popId = useRef<number>(0);
  const cookieRef = useRef<HTMLImageElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dropsRef = useRef<RainDrop[]>([]);
  const rafRef = useRef<number>(0);

  const [prestige, setPrestige] = useState(0);
  // Exponential bonus: rebirth N gives 2^(N-1)*2%, cumulative = 2%*(2^prestige - 1)
  const prestigeMult = 1 + 0.02 * (Math.pow(2, prestige) - 1);

  const perClick =
    (1 +
      UPGRADES.filter((u) => u.type === "click").reduce(
        (sum, u) => sum + (owned[u.id] || 0) * u.power,
        0
      )) *
    prestigeMult;
  const perSecond =
    UPGRADES.filter((u) => u.type === "auto").reduce(
      (sum, u) => sum + (owned[u.id] || 0) * u.power,
      0
    ) * prestigeMult;
  const cursorCount = owned["cursor"] || 0;
  // each cursor poke is worth a full click (perClick), CC-style auto-clicker synergy
  const cursorCps = (cursorCount * perClick) / (CURSOR_INTERVAL_MS / 1000);
  // ref so the cursor timers always read the current click value (no stale closure)
  const perClickRef = useRef(perClick);
  perClickRef.current = perClick;

  // ---- scale-to-fit so layout stays identical at any zoom/window size ----
  const [scale, setScale] = useState(1);
  useEffect(() => {
    function updateScale() {
      const s = Math.min(window.innerWidth / DESIGN_W, window.innerHeight / DESIGN_H);
      setScale(s);
    }
    updateScale();
    window.addEventListener("resize", updateScale);
    return () => window.removeEventListener("resize", updateScale);
  }, []);

  // ---- cookie rain ----
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const cv = canvas;
    const ctx = cv.getContext("2d")!;
    const cookieImg = new Image();
    cookieImg.src = "/newcookie.png";

    function resize() {
      cv.width = DESIGN_W;
      cv.height = DESIGN_H;
      dropsRef.current = Array.from({ length: RAIN_COUNT }, () =>
        makeDrop(cv.width, cv.height, true)
      );
    }
    resize();

    function tick() {
      ctx.clearRect(0, 0, cv.width, cv.height);
      dropsRef.current.forEach((d) => {
        d.y += d.speed;
        d.rot += d.rotSpeed;
        if (d.y - d.size > cv.height) {
          Object.assign(d, makeDrop(cv.width, cv.height, false));
        }
        ctx.save();
        ctx.filter = "brightness(0.55)";
        ctx.translate(d.x, d.y);
        ctx.rotate(d.rot);
        if (cookieImg.complete && cookieImg.naturalWidth > 0)
          ctx.drawImage(cookieImg, -d.size / 2, -d.size / 2, d.size, d.size);
        ctx.filter = "none";
        ctx.restore();
      });
      rafRef.current = requestAnimationFrame(tick);
    }
    cookieImg.onload = tick;
    if (cookieImg.complete) tick();

    return () => {
      cancelAnimationFrame(rafRef.current);
    };
  }, []);

  // ---- passive income ----
  useEffect(() => {
    if (perSecond <= 0) return;
    const t = setInterval(() => setCoins((c) => c + perSecond / 10), 100);
    return () => clearInterval(t);
  }, [perSecond]);

  // ---- orbital cursors ----
  const [, setTick] = useState(0);
  useEffect(() => {
    if (cursorCount <= 0) return;
    const t = setInterval(() => setTick((x) => x + 1), 50);
    return () => clearInterval(t);
  }, [cursorCount]);

  const cursors = useMemo(() => {
    return Array.from({ length: cursorCount }, (_, i) => {
      const angle = (i / cursorCount) * Math.PI * 2 - Math.PI / 2;
      const x = Math.cos(angle) * ORBIT_RADIUS;
      const y = Math.sin(angle) * ORBIT_RADIUS;
      const rot = (Math.atan2(-y, -x) * 180) / Math.PI + 90;
      return {
        i, x, y, rot,
        px: -x * 0.14,
        py: -y * 0.14,
        delay: (i / Math.max(cursorCount, 1)) * CURSOR_INTERVAL_MS,
      };
    });
  }, [cursorCount]);

  useEffect(() => {
    if (cursorCount <= 0) return;
    const timers = cursors.map((c) =>
      window.setTimeout(() => {
        const iv = window.setInterval(() => {
          const val = perClickRef.current; // each cursor poke = one click
          setCoins((cn) => cn + val);
          const id = popId.current++;
          setPops((p) => [...p, { id, x: 210 + c.x, y: 210 + c.y, val, auto: true }]);
          setTimeout(() => setPops((p) => p.filter((pop) => pop.id !== id)), 800);
        }, CURSOR_INTERVAL_MS);
        (c as unknown as { _t: number })._t = iv;
      }, c.delay)
    );
    return () => {
      timers.forEach((t) => window.clearTimeout(t));
      cursors.forEach((c) => {
        const id = (c as unknown as { _t?: number })._t;
        if (id) window.clearInterval(id);
      });
    };
  }, [cursors, cursorCount]);

  const handleClick = (e: React.MouseEvent<HTMLImageElement>) => {
    setCoins((c) => c + perClick);
    cookieRef.current?.animate(
      [
        { transform: "scale(1)" },
        { transform: "scale(0.86)" },
        { transform: "scale(1.08)" },
        { transform: "scale(0.97)" },
        { transform: "scale(1)" },
      ],
      { duration: 320, easing: "cubic-bezier(.34,1.56,.64,1)" }
    );
    const id = popId.current++;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    setPops((p) => [...p, { id, x, y, val: perClick }]);
    setTimeout(() => setPops((p) => p.filter((pop) => pop.id !== id)), 800);
  };

  // ---- bulk buying (1 / 10 / Max) ----
  const [buyAmt, setBuyAmt] = useState<1 | 10 | "max">(1);

  // total cost to buy n of an upgrade starting from `have`
  const costForN = (u: Upgrade, have: number, n: number): number => {
    const first = u.baseCost * Math.pow(1.15, have);
    return Math.floor((first * (Math.pow(1.15, n) - 1)) / 0.15);
  };

  // how many can be afforded with `money`
  const maxAffordable = (u: Upgrade, have: number, money: number): number => {
    const first = u.baseCost * Math.pow(1.15, have);
    const n = Math.floor(Math.log((money * 0.15) / first + 1) / Math.log(1.15));
    return Math.max(0, n);
  };

  // resolve how many to buy + the cost, for the current buyAmt
  const planBuy = (u: Upgrade): { count: number; cost: number } => {
    const have = owned[u.id] || 0;
    const count = buyAmt === "max" ? maxAffordable(u, have, coins) : buyAmt;
    return { count, cost: count > 0 ? costForN(u, have, count) : costFor(u, have) };
  };

  const buy = (u: Upgrade) => {
    const have = owned[u.id] || 0;
    const count = buyAmt === "max" ? maxAffordable(u, have, coins) : buyAmt;
    if (count <= 0) return;
    const cost = costForN(u, have, count);
    if (coins < cost) return;
    setCoins((c) => c - cost);
    setOwned((o) => ({ ...o, [u.id]: have + count }));
  };

  // ---- rebirth / prestige ----
  const totalEarned = useRef(0);
  totalEarned.current = Math.max(totalEarned.current, coins);
  // Requirement scales: 1M, 5M, 25M, 125M, ... (×5 each rebirth)
  const rebirthRequirement = 1e6 * Math.pow(5, prestige);
  const nextRebirthBonus = Math.pow(2, prestige) * 2; // % gained on next rebirth
  const canRebirth = Math.max(totalEarned.current, coins) >= rebirthRequirement;

  const rebirth = () => {
    if (!canRebirth) return;
    setPrestige((p) => p + 1);
    setCoins(0);
    setOwned({});
    totalEarned.current = 0;
  };

  // ---- wallet / supabase persistence ----
  const [wallet, setWallet] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const connectWallet = async () => {
    const provider = getPhantom();
    if (!provider) {
      window.open("https://phantom.app/", "_blank");
      return;
    }
    try {
      const resp = await provider.connect();
      setWallet(resp.publicKey.toString());
    } catch {
      // user rejected
    }
  };

  // The wallet whose data is CURRENTLY in React state. A save is only ever
  // allowed when this matches the connected wallet — this is what prevents one
  // wallet's progress (or an un-loaded zero state) from being written under
  // another wallet's key during the switch transition.
  const loadedWalletRef = useRef<string | null>(null);

  // load this wallet's island on connect
  useEffect(() => {
    if (!wallet) return;
    // mark state as "not belonging to any wallet" until the load completes, so
    // no autosave/flush can fire with stale or empty data mid-switch.
    setLoaded(false);
    loadedWalletRef.current = null;
    let ignore = false; // guard against out-of-order responses on fast switches
    (async () => {
      const { data, error } = await supabase
        .from("islands")
        .select("*")
        .eq("wallet", wallet)
        .maybeSingle<IslandRow>();
      if (ignore) return; // a newer wallet was selected before this resolved
      if (error) {
        // On a read error, do NOT clobber: leave the wallet unloaded so we
        // never overwrite good server data with a blank local state.
        console.error("island load failed:", error);
        return;
      }
      if (data) {
        setCoins(data.coins);
        setOwned(data.owned || {});
        setPrestige(data.prestige);
        totalEarned.current = data.total_earned;
      } else {
        // genuinely new wallet — start fresh
        setCoins(0);
        setOwned({});
        setPrestige(0);
        totalEarned.current = 0;
      }
      loadedWalletRef.current = wallet;
      setLoaded(true);
    })();
    return () => { ignore = true; };
  }, [wallet]);

  // keep a live snapshot so background savers always read current values.
  // It carries the wallet the state belongs to, so a save can verify ownership.
  const saveStateRef = useRef({ wallet: loadedWalletRef.current, coins, owned, prestige, total: totalEarned.current });
  saveStateRef.current = { wallet: loadedWalletRef.current, coins, owned, prestige, total: totalEarned.current };

  const buildRow = (w: string): IslandRow => {
    const s = saveStateRef.current;
    return {
      wallet: w,
      name: `${w.slice(0, 4)}...${w.slice(-4)}'s Island`,
      coins: s.coins,
      owned: s.owned,
      prestige: s.prestige,
      total_earned: s.total,
      updated_at: new Date().toISOString(),
    };
  };

  // Only save when the in-memory state actually belongs to the connected wallet.
  // Returns the row that will be written, or null if a save must be skipped.
  const rowToSaveFor = (w: string): IslandRow | null => {
    const s = saveStateRef.current;
    if (s.wallet !== w) return null; // state belongs to a different (or no) wallet
    return buildRow(w);
  };

  // Build the RPC argument payload for the monotonic save_island() function.
  // The DB function rejects any save that would reduce progress, so resets are
  // impossible regardless of what the client sends.
  const rpcArgsFor = (w: string) => {
    const row = rowToSaveFor(w);
    if (!row) return null;
    return {
      p_wallet: row.wallet,
      p_name: row.name,
      p_coins: row.coins,
      p_owned: row.owned,
      p_prestige: row.prestige,
      p_total_earned: row.total_earned,
    };
  };

  // periodic autosave while connected
  useEffect(() => {
    if (!wallet || !loaded) return;
    // NOTE: supabase queries are lazy — must await/then or the request is never sent
    const save = async () => {
      const args = rpcArgsFor(wallet);
      if (!args) return;
      await supabase.rpc("save_island", args);
    };
    const iv = setInterval(save, 4000);
    return () => { clearInterval(iv); void save(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wallet, loaded]);

  // Persist immediately on rebirth. A rebirth resets coins/owned and bumps
  // prestige; if the player reloaded before the 4s autosave fired, the old
  // (expensive) upgrade counts would load back and prices would look unchanged.
  // Saving the instant prestige changes closes that window.
  const prevPrestige = useRef(prestige);
  useEffect(() => {
    if (!wallet || !loaded) return;
    if (prevPrestige.current === prestige) return;
    prevPrestige.current = prestige;
    const args = rpcArgsFor(wallet); // reads the post-rebirth snapshot (owned {}, coins 0)
    if (args) void supabase.rpc("save_island", args);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prestige, wallet, loaded]);

  // reliable flush on tab close / reload — keepalive lets the request outlive the page
  useEffect(() => {
    if (!wallet || !loaded) return;
    const flush = () => {
      const args = rpcArgsFor(wallet);
      if (!args) return;
      fetch(`${import.meta.env.VITE_SUPABASE_URL}/rest/v1/rpc/save_island`, {
        method: "POST",
        keepalive: true,
        headers: {
          "Content-Type": "application/json",
          apikey: import.meta.env.VITE_SUPABASE_ANON_KEY as string,
          Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
        },
        body: JSON.stringify(args),
      }).catch(() => {});
    };
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("beforeunload", flush);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wallet, loaded]);

  // ---- chat ----
  const [chatMessages, setChatMessages] = useState<{ id: number; user: string; text: string }[]>([
    { id: 1, user: "System", text: "Welcome to the bakery! Say hi to other players." },
    { id: 2, user: "CookieMonster", text: "anyone else on Factory tier yet?" },
  ]);
  const [chatInput, setChatInput] = useState("");
  const chatId = useRef(3);
  const sendChat = () => {
    const text = chatInput.trim();
    if (!text) return;
    setChatMessages((m) => [...m, { id: chatId.current++, user: "You", text }]);
    setChatInput("");
  };

  // ---- contract address (memecoin) ----
  const CA = "CoiNxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
  const [copied, setCopied] = useState(false);
  const copyCA = () => {
    navigator.clipboard?.writeText(CA);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  // ---- left panel tabs ----
  const [leftTab, setLeftTab] = useState<"chat" | "visit" | "rebirth">("chat");

  // ---- visit other players ----
  const [islands, setIslands] = useState<IslandRow[]>([]);
  const [visited, setVisited] = useState<IslandRow | null>(null);

  useEffect(() => {
    if (leftTab !== "visit") return;
    (async () => {
      const { data } = await supabase
        .from("islands")
        .select("*")
        .order("coins", { ascending: false })
        .limit(20)
        .returns<IslandRow[]>();
      setIslands((data || []).filter((i) => i.wallet !== wallet));
    })();
  }, [leftTab, wallet]);

  return (
    <div
      className="fixed inset-0 overflow-hidden flex items-center justify-center"
      style={{
        fontFamily: "'PixelSprout', system-ui, sans-serif",
        background: "radial-gradient(circle at 50% 40%, #e3cda3 0%, #cdb184 70%, #bfa074 100%)",
      }}
    >
    <div
      className="relative overflow-hidden text-neutral-100"
      style={{
        width: DESIGN_W,
        height: DESIGN_H,
        flex: "none",
        transform: `scale(${scale})`,
        fontFamily: "'PixelSprout', system-ui, sans-serif",
      }}
    >
      {/* cookie rain canvas — sits behind everything */}
      <canvas ref={canvasRef} className="absolute inset-0 pointer-events-none" style={{ zIndex: 0 }} />

      <div className="absolute inset-0" style={{ zIndex: 1 }}>
        {/* Cookie centered */}
        <div
          className="absolute"
          style={{ left: DESIGN_W / 2, top: "50%", transform: "translate(-50%, -50%)", width: 420, height: 420 }}
        >
          {/* counter */}
          <div
            className="absolute left-1/2 text-center drop-shadow-[0_2px_6px_rgba(0,0,0,0.9)] whitespace-nowrap"
            style={{ top: -230, transform: "translateX(-50%)" }}
          >
            <div className="text-8xl tabular-nums">{fmt(coins)}</div>
            <div className="text-2xl mt-1 opacity-90">$TOKEN</div>
            <div className="text-lg mt-2 opacity-75">
              {fmtRate(perSecond + cursorCps)}/sec &middot; {fmt(perClick)}/click
            </div>
          </div>

          {/* rotating sun-ray glow behind the cookie */}
          <div className="cookie-glow pointer-events-none absolute left-1/2 top-1/2" />

          {/* idle bob + cookie */}
          <div className="relative w-full h-full animate-[idleBob_3s_ease-in-out_infinite]">
            <img
              ref={cookieRef}
              src="/newcookie.png"
              alt="Click the cookie"
              onClick={handleClick}
              draggable={false}
              className="absolute inset-0 w-full h-full object-contain cursor-pointer select-none drop-shadow-[0_14px_40px_rgba(0,0,0,0.6)]"
              style={{ willChange: "transform" }}
            />

            {/* orbital cursors */}
            {cursors.map((c) => (
              <img
                key={c.i}
                src="/cursor_2.png"
                alt=""
                className="absolute pointer-events-none select-none orbital-cursor"
                style={{
                  left: "50%", top: "50%", width: 56, height: 56,
                  "--x": `${c.x}px`, "--y": `${c.y}px`,
                  "--px": `${c.px}px`, "--py": `${c.py}px`,
                  "--rot": `${c.rot}deg`,
                  animationDelay: `${c.delay}ms`,
                } as React.CSSProperties}
                draggable={false}
              />
            ))}

            {pops.map((p) => (
              <span
                key={p.id}
                className="pointer-events-none absolute text-3xl text-white drop-shadow-[0_2px_4px_rgba(0,0,0,0.9)] animate-[float_0.8s_ease-out_forwards]"
                style={{ left: p.x, top: p.y }}
              >
                +{fmt(p.val)}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>

    {/* Upgrade shop — darker */}
    <aside className="ui-panel absolute right-0 top-0 bottom-0 w-[460px] flex flex-col">
          {/* Wallet bar */}
          <button
            onClick={connectWallet}
            className={`ui-btn ${wallet ? "ui-btn-blue" : ""} shrink-0 mx-3 mt-3 flex items-center justify-center gap-2 text-sm font-bold text-white drop-shadow-[0_1px_2px_rgba(0,0,0,1)]`}
          >
            <span className={`h-2 w-2 rounded-full ${wallet ? "bg-emerald-300" : "bg-amber-300"}`} />
            {wallet ? `${wallet.slice(0, 4)}...${wallet.slice(-4)}` : "Connect Wallet"}
          </button>
          <div className="flex items-center justify-between px-4 pt-3 pb-2 shrink-0">
            <h2 className="text-sm uppercase tracking-wide text-stone-800 font-bold">Upgrades</h2>
            <div className="flex gap-1.5">
              {([1, 10, "max"] as const).map((amt) => (
                <button
                  key={String(amt)}
                  onClick={() => setBuyAmt(amt)}
                  className={`ui-btn-sm text-xs font-bold text-white drop-shadow-[0_1px_2px_rgba(0,0,0,1)] ${
                    buyAmt === amt ? "active" : ""
                  }`}
                >
                  {amt === "max" ? "Max" : `+${amt}`}
                </button>
              ))}
            </div>
          </div>
          <div className="nice-scroll flex-1 overflow-y-auto px-4 pb-4 space-y-3">
          {UPGRADES.map((u) => {
            const have = owned[u.id] || 0;
            const { count, cost } = planBuy(u);
            const afford = count > 0 && coins >= cost;
            return (
              <button
                key={u.id}
                onClick={() => buy(u)}
                disabled={!afford}
                className={`ui-btn group relative w-full flex items-center gap-3 text-left ${
                  afford ? "" : "cursor-not-allowed"
                }`}
              >
                <div className="relative h-12 w-12 shrink-0 grid place-items-center overflow-hidden bg-black/30 border border-black/30 rounded-sm">
                  {u.sprite ? (
                    <div
                      style={{
                        width: SPRITE_CELL,
                        height: SPRITE_CELL,
                        backgroundImage: "url(/79015.png)",
                        backgroundPosition: `-${u.sprite[0] * SPRITE_CELL}px -${u.sprite[1] * SPRITE_CELL}px`,
                        backgroundSize: `${SPRITE_SHEET_W}px ${SPRITE_SHEET_H}px`,
                        imageRendering: "pixelated",
                      }}
                    />
                  ) : u.icon ? (
                    <img src={u.icon} alt={u.name} className="h-10 w-10 object-contain" draggable={false} />
                  ) : (
                    <span className="text-[9px] opacity-70">ICON</span>
                  )}
                </div>
                <div className="relative flex-1 min-w-0">
                  <div className="text-base font-bold text-white drop-shadow-[0_1px_4px_rgba(0,0,0,1)]">{u.name}</div>
                  <div className="text-xs text-white/90 drop-shadow-[0_1px_3px_rgba(0,0,0,1)]">
                    {u.type === "click" ? `+${u.power}/click` : u.type === "auto" ? `+${fmt(u.power)}/sec` : `auto-clicks (1 click each)`}
                  </div>
                </div>
                <div className="relative text-right shrink-0">
                  <div className="text-sm text-amber-300 drop-shadow-[0_1px_3px_rgba(0,0,0,1)]">{fmt(cost)}</div>
                  <div className="text-[10px] text-white/75 drop-shadow-[0_1px_3px_rgba(0,0,0,1)]">
                    owned {have}{count > 1 ? ` · +${count}` : ""}
                  </div>
                </div>
              </button>
            );
          })}
          </div>
        </aside>

        {/* Social / players panel */}
        <aside className="ui-panel absolute left-0 top-0 bottom-0 w-[460px] flex flex-col">
          <div className="flex shrink-0 gap-1.5 p-2">
            {(["chat", "visit", "rebirth"] as const).map((tab) => (
              <button
                key={tab}
                onClick={() => setLeftTab(tab)}
                className={`ui-btn-sm flex-1 text-xs uppercase tracking-wide font-bold text-white drop-shadow-[0_1px_2px_rgba(0,0,0,1)] ${
                  leftTab === tab ? "active" : ""
                }`}
              >
                {tab === "chat" ? "Chat" : tab === "visit" ? "Visit" : "Rebirth"}
              </button>
            ))}
          </div>

          {leftTab === "chat" && (
            <div className="tab-panel flex-1 flex flex-col min-h-0">
              <div className="nice-scroll flex-1 overflow-y-auto px-4 py-3 space-y-2">
                {chatMessages.map((m) => (
                  <div key={m.id} className="text-sm">
                    <span className={m.user === "You" ? "text-amber-700 font-bold" : "text-sky-800 font-bold"}>{m.user}: </span>
                    <span className="text-stone-800">{m.text}</span>
                  </div>
                ))}
              </div>
              <div className="shrink-0 p-3 flex gap-2">
                <input
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && sendChat()}
                  placeholder="Say something..."
                  className="flex-1 min-w-0 rounded bg-black/15 border border-black/20 px-3 py-2 text-sm text-stone-900 placeholder:text-stone-600 outline-none focus:border-black/40"
                />
                <button
                  onClick={sendChat}
                  className="ui-btn ui-btn-blue shrink-0 text-sm text-white font-bold drop-shadow-[0_1px_2px_rgba(0,0,0,1)]"
                >
                  Send
                </button>
              </div>
            </div>
          )}

          {leftTab === "visit" && (
            <div className="tab-panel nice-scroll flex-1 overflow-y-auto px-4 py-3 space-y-3">
              <p className="text-xs text-stone-700 mb-1">Visit other players' cookie islands:</p>
              {islands.length === 0 && (
                <p className="text-sm text-stone-600">No other islands yet — connect a wallet and start baking!</p>
              )}
              {islands.map((p) => (
                <button
                  key={p.wallet}
                  onClick={() => setVisited(p)}
                  className="ui-btn group relative w-full flex items-center gap-3 text-left"
                >
                  <div className="relative flex-1 min-w-0">
                    <div className="text-sm text-white drop-shadow-[0_1px_3px_rgba(0,0,0,1)]">{p.name}</div>
                    <div className="text-xs text-white/80 drop-shadow-[0_1px_3px_rgba(0,0,0,1)]">Prestige {p.prestige}</div>
                  </div>
                  <div className="relative text-sm text-amber-300 drop-shadow-[0_1px_3px_rgba(0,0,0,1)] shrink-0">
                    {fmt(p.coins)}
                  </div>
                </button>
              ))}
              {visited && (
                <div className="text-sm text-stone-800 pt-2 space-y-1">
                  <div className="text-center font-bold text-stone-900">{visited.name}</div>
                  <div>$TOKEN: <span className="text-amber-700 font-bold">{fmt(visited.coins)}</span></div>
                  <div>Prestige: <span className="text-amber-700 font-bold">{visited.prestige}</span></div>
                  {Object.entries(visited.owned).map(([id, count]) => {
                    const u = UPGRADES.find((u) => u.id === id);
                    if (!u || !count) return null;
                    return (
                      <div key={id} className="text-xs text-stone-700">
                        {u.name}: <span className="text-stone-900 font-bold">{count}</span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {leftTab === "rebirth" && (
            <div className="tab-panel nice-scroll flex-1 overflow-y-auto px-4 py-3 space-y-3">
              <p className="text-xs text-stone-700">
                Rebirth resets your $TOKEN and upgrades, but grants a permanent production multiplier that carries over forever.
              </p>

              {/* Requirements */}
              <div className="rounded-md border border-amber-400/40 bg-amber-100/60 px-3 py-2 space-y-1">
                <div className="text-xs font-bold text-amber-900 uppercase tracking-wide">Requirements</div>
                <div className="flex items-center justify-between text-xs text-stone-800">
                  <span>Lifetime $TOKEN needed</span>
                  <span className="font-bold text-amber-700">{fmt(rebirthRequirement)}</span>
                </div>
                <div className="flex items-center justify-between text-xs text-stone-800">
                  <span>Your lifetime earned</span>
                  <span className={`font-bold ${canRebirth ? "text-green-700" : "text-red-600"}`}>
                    {fmt(Math.max(totalEarned.current, coins))}
                  </span>
                </div>
                {!canRebirth && (
                  <div className="text-xs text-red-600 pt-0.5">
                    Need {fmt(rebirthRequirement - Math.max(totalEarned.current, coins))} more to unlock rebirth.
                  </div>
                )}
              </div>

              {/* Rewards — show scaling ladder */}
              <div className="rounded-md border border-stone-300/60 bg-white/40 px-3 py-2 space-y-1">
                <div className="text-xs font-bold text-stone-700 uppercase tracking-wide">Bonus Scaling</div>
                {[0,1,2,3,4].map((n) => (
                  <div key={n} className={`flex items-center justify-between text-xs ${n < prestige ? "text-stone-400 line-through" : n === prestige ? "text-amber-800 font-bold" : "text-stone-600"}`}>
                    <span>Rebirth {n + 1} — need {fmt(1e6 * Math.pow(5, n))}</span>
                    <span>+{Math.pow(2, n) * 2}%</span>
                  </div>
                ))}
                <div className="text-xs text-stone-400 pt-0.5">Requirement ×5 each rebirth · bonus doubles each time</div>
              </div>

              {/* Current stats */}
              <div className="text-sm text-stone-800 space-y-1">
                <div>Current bonus: <span className="text-amber-700 font-bold">+{(0.02 * (Math.pow(2, prestige) - 1) * 100).toFixed(1)}%</span></div>
                <div>Next rebirth: <span className="text-amber-700 font-bold">+{nextRebirthBonus}%</span></div>
              </div>

              <button
                onClick={rebirth}
                disabled={!canRebirth}
                className={`ui-btn group relative w-full flex items-center justify-center text-white ${
                  !canRebirth ? "cursor-not-allowed opacity-60" : ""
                }`}
              >
                <span className="relative drop-shadow-[0_1px_3px_rgba(0,0,0,1)] font-bold">
                  {!canRebirth ? "Not Ready" : `Rebirth (+${nextRebirthBonus}%)`}
                </span>
              </button>
            </div>
          )}
        </aside>

      {/* Floating controls beside the left panel */}
      <div className="absolute top-4 z-40 flex flex-col gap-2 w-44" style={{ left: 476 }}>
        <button className="ui-btn text-sm font-bold text-white drop-shadow-[0_1px_2px_rgba(0,0,0,1)]">
          Settings
        </button>
        <button className="ui-btn text-sm font-bold text-white drop-shadow-[0_1px_2px_rgba(0,0,0,1)]">
          Customize
        </button>
      </div>

      {/* Floating controls beside the right panel */}
      <div className="absolute top-4 z-40 flex flex-col gap-2 w-44" style={{ right: 476 }}>
        <button
          onClick={copyCA}
          className="ui-btn text-xs font-bold text-white drop-shadow-[0_1px_2px_rgba(0,0,0,1)] truncate"
          title={CA}
        >
          {copied ? "Copied!" : `CA: ${CA.slice(0, 4)}...${CA.slice(-4)}`}
        </button>
        <button className="ui-btn ui-btn-blue text-sm font-bold text-white drop-shadow-[0_1px_2px_rgba(0,0,0,1)]">
          Buy
        </button>
      </div>

      <style>{`
        @keyframes float {
          0%   { transform: translateY(0); opacity: 1; }
          100% { transform: translateY(-48px); opacity: 0; }
        }
        @keyframes idleBob {
          0%, 100% { transform: translateY(0); }
          50%       { transform: translateY(-8px); }
        }
        .cookie-glow {
          width: 620px;
          height: 620px;
          margin-left: -310px;
          margin-top: -310px;
          z-index: -1;
          background: repeating-conic-gradient(
            rgba(255,255,255,0.28) 0deg 6deg,
            rgba(255,255,255,0) 6deg 12deg
          );
          -webkit-mask-image: radial-gradient(circle, #000 0%, #000 30%, transparent 70%);
          mask-image: radial-gradient(circle, #000 0%, #000 30%, transparent 70%);
          animation: spinGlow 18s linear infinite;
          will-change: transform;
        }
        @keyframes spinGlow {
          from { transform: rotate(0deg); }
          to   { transform: rotate(360deg); }
        }
        .orbital-cursor {
          transform: translate(calc(-50% + var(--x)), calc(-50% + var(--y))) rotate(var(--rot));
          animation: cursorPoke 5s cubic-bezier(.4,0,.2,1) infinite;
          transform-origin: center center;
          will-change: transform;
        }
        @keyframes cursorPoke {
          0%, 80%, 100% { transform: translate(calc(-50% + var(--x)), calc(-50% + var(--y))) rotate(var(--rot)); }
          88%           { transform: translate(calc(-50% + var(--x) + var(--px)), calc(-50% + var(--y) + var(--py))) rotate(var(--rot)); }
          96%           { transform: translate(calc(-50% + var(--x)), calc(-50% + var(--y))) rotate(var(--rot)); }
        }
        .stone-btn { transition: filter 250ms ease-out, transform 150ms cubic-bezier(.34,1.56,.64,1), opacity 250ms ease; }
        .stone-btn:hover:not(:disabled) { filter: brightness(1.18); transform: translateY(-2px); }
        .stone-btn:active:not(:disabled) { transform: translateY(0) scale(.98); filter: brightness(.95); }

        /* ---- tilemap 9-slice UI ---- */
        .ui-panel {
          border-style: solid;
          border-width: 16px;
          border-image: url(/ui/cream.png) 7 fill repeat;
        }
        .ui-btn {
          border-style: solid;
          border-width: 13px;
          border-image: url(/ui/brown.png) 7 fill repeat;
          background: transparent;
          transition: filter 200ms ease-out, transform 140ms cubic-bezier(.34,1.56,.64,1), opacity 200ms ease;
        }
        .ui-btn:hover:not(:disabled) { filter: brightness(1.14); transform: translateY(-2px); }
        .ui-btn:active:not(:disabled) { transform: translateY(0) scale(.97); filter: brightness(.9); }
        .ui-btn:disabled { filter: grayscale(.5) brightness(.7); }
        .ui-btn-blue { border-image: url(/ui/blue.png) 7 fill repeat; }
        /* compact button for tabs / buy-amount */
        .ui-btn-sm {
          border-style: solid;
          border-width: 10px;
          border-image: url(/ui/brown.png) 7 fill repeat;
          background: transparent;
          transition: filter 180ms ease-out, transform 120ms cubic-bezier(.34,1.56,.64,1);
        }
        .ui-btn-sm:hover:not(:disabled) { filter: brightness(1.14); transform: translateY(-1px); }
        .ui-btn-sm:active:not(:disabled) { transform: translateY(0) scale(.96); filter: brightness(.9); }
        .ui-btn-sm.active { border-image: url(/ui/blue.png) 7 fill repeat; }

        @keyframes fadeInUp {
          from { opacity: 0; transform: translateY(8px); }
          to   { opacity: 1; transform: translateY(0); }
        }
        .tab-panel { animation: fadeInUp .28s ease-out; }

        /* nicer scrollbars */
        .nice-scroll::-webkit-scrollbar { width: 8px; }
        .nice-scroll::-webkit-scrollbar-thumb { background: rgba(255,255,255,.15); border-radius: 4px; }
        .nice-scroll::-webkit-scrollbar-thumb:hover { background: rgba(255,255,255,.28); }
        .nice-scroll::-webkit-scrollbar-track { background: transparent; }

        button { transition: background-color .2s ease, color .2s ease, transform .15s ease, opacity .2s ease; }
      `}</style>
    </div>
  );
}
