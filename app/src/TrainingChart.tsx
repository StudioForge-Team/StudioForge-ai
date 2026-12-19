import { useState } from "react";
import type { ContributionPoint } from "../electron/contribute";
import type { ForgeChatSmartsPoint } from "../electron/forgeTypes";
import { FORGE_CHAT_NAME } from "./chat/forgeChatModel";

type Tab = "forge" | "chat";

type Props = {
  history: ContributionPoint[];
  live?: boolean;
  enabled?: boolean | null;
  chatHistory?: ForgeChatSmartsPoint[];
  chatExamples?: number;
  chatLessons?: number;
  chatTeacherOnly?: boolean;
  chatTeacherModel?: string;
  chatTeacherCurated?: number;
  chatTeacherPending?: number;
  chatTeacherStatus?: string;
  forgeTotal?: number | null;
};

function Tabs({ tab, setTab }: { tab: Tab; setTab: (next: Tab) => void }) {
  return (
    <div className="tm-chart-tabs" role="tablist" aria-label="Training model">
      <button type="button" role="tab" aria-selected={tab === "forge"} className={tab === "forge" ? "on" : ""} onClick={() => setTab("forge")}>
        Forge 3D
      </button>
      <button type="button" role="tab" aria-selected={tab === "chat"} className={tab === "chat" ? "on" : ""} onClick={() => setTab("chat")}>
        {FORGE_CHAT_NAME}
      </button>
    </div>
  );
}

function Sparkline({ points }: { points: number[] }) {
  const width = 230;
  const height = 76;
  const values = points.length ? [0, ...points.slice(-40)] : [0, 0];
  const max = Math.max(1, ...values);
  const x = (index: number) => 4 + (index / Math.max(1, values.length - 1)) * (width - 8);
  const y = (value: number) => height - 5 - (value / max) * (height - 12);
  const line = values.map((value, index) => `${index === 0 ? "M" : "L"}${x(index).toFixed(1)} ${y(value).toFixed(1)}`).join(" ");
  const lastX = x(values.length - 1);
  const lastY = y(values[values.length - 1]);
  return (
    <svg className="tm-smarts-spark" viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <path d={line} fill="none" stroke="var(--accent)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={lastX} cy={lastY} r="4.5" fill="var(--text)" />
    </svg>
  );
}

function SmartsHero({ name, label, value, points, copy }: { name: string; label: string; value: number; points: number[]; copy: string }) {
  const shown = Math.max(0, Math.round(value));
  return (
    <div className="tm-smarts" role="status" aria-label={`${name} ${label} ${shown.toLocaleString()}`}>
      <span className="tm-smarts-label">{label}</span>
      <div className="tm-smarts-main">
        <strong className="tm-smarts-number">{shown}</strong>
        <Sparkline points={points} />
      </div>
      <p className="tm-smarts-copy">{copy}</p>
    </div>
  );
}

/** One card, two tabs, and one measured quality score for each model. */
export function TrainingChart({
  history,
  live = false,
  enabled = null,
  chatHistory = [],
  forgeTotal = null,
  chatExamples = 0,
  chatLessons = 0,
  chatTeacherOnly = false,
  chatTeacherModel = "",
  chatTeacherCurated = 0,
  chatTeacherPending = 0,
  chatTeacherStatus = "",
}: Props) {
  const [tab, setTab] = useState<Tab>("forge");

  if (tab === "chat") {
    const copy = [
      `${FORGE_CHAT_NAME} learns from every finished chat, whichever model wrote it. ${chatTeacherModel ? `${chatTeacherModel} refines each chat lesson.` : "A separate teacher model refines each chat lesson."}`,
      `${chatExamples.toLocaleString()} example${chatExamples === 1 ? "" : "s"}`,
      chatLessons > 0 ? `· ${chatLessons.toLocaleString()} teacher lesson${chatLessons === 1 ? "" : "s"}` : "",
      chatTeacherModel
        ? `· ${chatTeacherCurated.toLocaleString()} refined${chatTeacherPending > 0 ? `, ${chatTeacherPending.toLocaleString()} waiting` : ""}`
        : "",
      chatTeacherStatus ? `· ${chatTeacherStatus}` : "",
      chatTeacherOnly ? "· Built-in patterns are off." : "",
    ].filter(Boolean).join(" ");
    const smarts = (point: ForgeChatSmartsPoint) =>
      Math.round(point.smarts * point.examples / (point.examples + 9));
    const history = chatHistory.map(smarts);
    const value = history.length ? history[history.length - 1] : 0;
    return (
      <div className="tm-chart-wrap">
        <Tabs tab={tab} setTab={setTab} />
        <SmartsHero name={FORGE_CHAT_NAME} label="SMARTS" value={value} points={history} copy={copy} />
      </div>
    );
  }

  const points = history.filter((point) => Number.isFinite(point.step) && point.step >= 0).slice(-180);
  const latestByRun = new Map<string, number>();
  const steps: number[] = [];
  for (const point of points) {
    const key = point.run || "current";
    latestByRun.set(key, Math.max(latestByRun.get(key) ?? 0, point.step));
    steps.push([...latestByRun.values()].reduce((sum, value) => sum + value, 0));
  }
  const total = forgeTotal ?? (steps.length ? steps[steps.length - 1] : 0);
  const value = total;
  const line = forgeTotal !== null && forgeTotal > 0 ? [...steps, forgeTotal] : steps;
  const copy = enabled === false
    ? "Training is off. Turn on Trainer above."
    : enabled === true && steps.length === 0
      ? "Waiting for the first training step."
      : `Training steps. Each pass adds steps.${live ? " Updating live." : ""}`;

  return (
    <div className="tm-chart-wrap">
      <Tabs tab={tab} setTab={setTab} />
      <SmartsHero name="Forge 3D" label="STEPS" value={value} points={line} copy={copy} />
    </div>
  );
}
