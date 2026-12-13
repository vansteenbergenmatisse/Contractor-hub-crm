"use client";

import { useRowGestures, type RowAction } from "@/features/app-shell";
import type { LiveBoardCard } from "../api/live-moves";
import type { LiveStagePlan } from "../api/stage-plan";

const svgProps = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, focusable: false } as const;

export type LiveCardActions = {
  plan: LiveStagePlan;
  showUndo: boolean;
  motion: string;
  onMove: (to: number) => void;
  onTrash: () => void;
  onUndo: () => void;
  onPick: () => void;
};

// One real deal. Without `actions` it is read-only: its only button is Move, disabled, described by
// the page's note. With them it has the design's card: the trash (Lost) top right, the main button
// to the next stage, Wait (Check Back Later), Undo after a move, and Move for the stage sheet.
export function LivePipelineCard({ item, slot, noteId, actions }: { item: LiveBoardCard; slot: number; noteId: string; actions?: LiveCardActions }) {
  const { card, rank, pending } = item;
  const menu: RowAction[] = [];
  if (actions && !pending) {
    if (actions.showUndo) menu.push({ label: "Undo", onAction: actions.onUndo });
    if (actions.plan.main) menu.push({ label: actions.plan.main.label, onAction: () => actions.onMove(actions.plan.main!.to) });
    if (actions.plan.wait !== null) menu.push({ label: "Wait", onAction: () => actions.onMove(actions.plan.wait!) });
    menu.push({ label: `Move ${card.name} to another stage`, onAction: actions.onPick });
    if (actions.plan.lost !== null) menu.push({ label: `Move ${card.name} to Lost`, onAction: actions.onTrash, tone: "danger" });
  }
  const gestures = useRowGestures<HTMLElement>({ label: card.name, actions: menu });
  const className = `fd-kc is-s${slot} is-r${rank}${actions && item.isNew ? " is-new" + actions.motion : ""}`;

  if (!actions) {
    return (
      <article className={className} aria-label={card.name} data-row-id={`pipeline-${card.id}`} tabIndex={-1}>
        <div className="fd-kt">
          <span className="fd-av" aria-hidden="true">{card.init}</span>
          <div className="fd-kx">
            <p className="fd-kn">{card.name}</p>
            {card.detail ? <p className="fd-ks">{card.detail}</p> : null}
          </div>
        </div>
        <p className="fd-km">
          {card.amount ? <b>{card.amount}</b> : null}
          {card.since ? <span>{card.since}</span> : null}
        </p>
        <div className="fd-kbs">
          <button type="button" className="fd-btn is-plain fd-k2" disabled aria-label={`Move ${card.name}: not available yet`} aria-describedby={noteId}>Move</button>
        </div>
      </article>
    );
  }

  const { plan } = actions;
  const since = pending ? "Moving…" : item.moved ? "Moved just now" : card.since;
  return (
    <article {...gestures} className={className} aria-label={card.name} aria-busy={pending || undefined} data-row-id={`pipeline-${card.id}`} tabIndex={-1}>
      <div className="fd-kt">
        <span className="fd-av" aria-hidden="true">{card.init}</span>
        <div className="fd-kx">
          <p className="fd-kn">{card.name}</p>
          {card.detail ? <p className="fd-ks">{card.detail}</p> : null}
        </div>
        {/* Drawn off, as in the design: the CSS (.fd-kcal.is-off + .fd-klost) uses it to push the
            trash to the top right corner. */}
        <button type="button" className="fd-ibtn fd-kcal is-off" tabIndex={-1} aria-hidden={true} />
        {plan.lost !== null ? (
          <button type="button" className="fd-ibtn fd-klost" aria-label={`Move ${card.name} to Lost`} disabled={pending} onClick={actions.onTrash}>
            <svg width="16" height="16" strokeWidth="2" {...svgProps}><path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12" /></svg>
          </button>
        ) : null}
      </div>
      <p className="fd-km">
        {card.amount ? <b>{card.amount}</b> : null}
        {since ? <span>{since}</span> : null}
        {actions.showUndo ? <button type="button" className="fd-link fd-kun" onClick={actions.onUndo}>Undo</button> : null}
        {/* Not in the design: the way in to the stage sheet for keyboard and touch, styled as Undo. */}
        <button
          type="button"
          className="fd-link fd-kun"
          style={actions.showUndo ? { marginLeft: 0 } : undefined}
          aria-label={`Move ${card.name} to another stage`}
          aria-haspopup="dialog"
          disabled={pending}
          onClick={actions.onPick}
        >
          Move
        </button>
      </p>
      {plan.main || plan.wait !== null ? (
        <div className="fd-kbs">
          {plan.main ? <button type="button" className="fd-btn fd-k1" disabled={pending} onClick={() => actions.onMove(plan.main!.to)}>{plan.main.label}</button> : null}
          {plan.wait !== null ? <button type="button" className="fd-btn is-plain fd-k2" disabled={pending} onClick={() => actions.onMove(plan.wait!)}>Wait</button> : null}
        </div>
      ) : null}
    </article>
  );
}
