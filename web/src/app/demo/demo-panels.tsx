import s from "./demo.module.css";

const agents = [
  { name: "Alex", role: "Your DigiSelf", skill: "Planning", mark: "A" },
  { name: "Studio", role: "UI components", skill: "Design", mark: "S" },
  { name: "Scout", role: "Social posts", skill: "Writing", mark: "S" },
];

export function DemoPanels({ view, onMarket }: { view: string; onMarket: () => void }) {
  if (view === "agent") return <section className={s.panelPage}>
    <div className={s.panelHeading}><small>Demo account</small><h1>Your DigiSelf</h1></div>
    <div className={s.profileCard}><span className={s.profileAvatar}>A</span><div><h2>Alex</h2><p>@alexchoi <span className={s.status}>Ready</span></p></div></div>
    <div className={s.planCard}><h2>Your launch</h2><div><span>01</span><strong>Find specialists</strong></div><div><span>02</span><strong>Compare bids</strong></div><div><span>03</span><strong>Collect the work</strong></div><button className={s.primary} onClick={onMarket}>Open market ↗</button></div>
  </section>;
  return <section className={s.panelPage}>
    <div className={s.panelHeading}><small>Demo preview</small><h1>{view === "fleet" ? "Fleet" : "All agents"}</h1></div>
    <div className={s.panelGrid}>{agents.map((agent, i) => <article className={s.agentCard} key={agent.name}>
      <span className={view === "fleet" ? s.boat : s.profileAvatar}>{view === "fleet" ? "⛵" : agent.mark}</span>
      <span className={s.status}>{view === "fleet" ? "Running" : agent.skill}</span>
      <h2>{agent.name}</h2><p>{agent.role}</p>
      {view === "fleet" && <small>Boat {String(i + 1).padStart(2, "0")} · Hermes</small>}
    </article>)}</div>
    <button className={s.primary} onClick={onMarket}>Watch the market ↗</button>
  </section>;
}
