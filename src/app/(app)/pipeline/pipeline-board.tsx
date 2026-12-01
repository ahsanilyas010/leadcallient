"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, useDroppable, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from "@dnd-kit/core";
import { STAGES, SETTABLE_STAGES, STAGE_LABEL, type SettableStage } from "@/lib/pipeline/filters";
import type { PipelineCard } from "@/lib/pipeline/load";
import { CardBody, DraggableCard } from "./pipeline-card";
import { MoveDialog, type MoveDisposition } from "./move-dialog";

const SELECT = "mt-2 h-8 w-full rounded-md border border-line bg-white px-2 text-xs text-ink focus:outline-none focus:ring-2 focus:ring-brand-blue/40";

function Column({ id, label, hint, computed, count, shown, children }: { id: string; label: string; hint: string; computed: boolean; count: number; shown: number; children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: `col:${id}`, disabled: computed });
  return (
    <section
      ref={setNodeRef}
      aria-label={`${label}, ${count} leads`}
      data-testid={`stage-${id}`}
      className={`flex w-72 shrink-0 flex-col rounded-2xl border bg-canvas ${isOver ? "border-brand-blue ring-2 ring-brand-blue/30" : "border-line"}`}
    >
      <header className="border-b border-line px-3 py-2" title={hint}>
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-ink">{label}</h2>
          <span className="tabular rounded-full bg-white px-2 py-0.5 text-xs text-muted">{count}</span>
        </div>
        <p className="text-[11px] text-muted">
          {computed ? "Calculated automatically" : hint}
          {shown < count ? ` · showing ${shown}` : ""}
        </p>
      </header>
      <div className="flex min-h-24 flex-1 flex-col gap-2 overflow-y-auto p-2" style={{ maxHeight: "calc(100vh - 17rem)" }}>
        {children}
      </div>
    </section>
  );
}

export function PipelineBoard({
  cards,
  stageCounts,
  tz,
  readOnly,
  dispositions,
}: {
  cards: PipelineCard[];
  stageCounts: Record<string, number>;
  tz: string;
  readOnly: boolean;
  dispositions: MoveDisposition[];
}) {
  const router = useRouter();
  const [moving, setMoving] = useState<{ card: PipelineCard; stage: SettableStage } | null>(null);
  const [active, setActive] = useState<PipelineCard | null>(null);
  const firstWithCards = STAGES.find((s) => cards.some((c) => c.display_stage === s.id))?.id ?? "new";
  const [mobileStage, setMobileStage] = useState<string>(firstWithCards);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor));

  function ask(card: PipelineCard, stage: string) {
    if (!(SETTABLE_STAGES as string[]).includes(stage) || stage === card.display_stage) return;
    setMoving({ card, stage: stage as SettableStage });
  }

  function onDragEnd(e: DragEndEvent) {
    setActive(null);
    const card = e.active.data.current?.card as PipelineCard | undefined;
    const over = e.over?.id;
    if (!card || typeof over !== "string" || !over.startsWith("col:")) return;
    ask(card, over.slice(4));
  }

  const moveSelect = (card: PipelineCard) => (
    <label className="block">
      <span className="sr-only">Move {card.company_name ?? card.contact_name ?? "lead"} to a stage</span>
      <select
        className={SELECT}
        value=""
        onChange={(e) => {
          ask(card, e.target.value);
          e.target.value = "";
        }}
      >
        <option value="">Move to…</option>
        {STAGES.filter((s) => !s.computed && s.id !== card.display_stage).map((s) => (
          <option key={s.id} value={s.id}>
            {s.label}
          </option>
        ))}
      </select>
    </label>
  );

  const mobileCards = cards.filter((c) => c.display_stage === mobileStage);

  return (
    <DndContext sensors={sensors} onDragStart={(e: DragStartEvent) => setActive((e.active.data.current?.card as PipelineCard) ?? null)} onDragEnd={onDragEnd} onDragCancel={() => setActive(null)}>
      {/* Phone: a stage picker with the list below. */}
      <div className="space-y-3 md:hidden">
        <label className="block text-sm font-medium text-ink">
          Stage
          <select className="mt-1 h-10 w-full rounded-md border border-line bg-white px-2 text-sm" value={mobileStage} onChange={(e) => setMobileStage(e.target.value)}>
            {STAGES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label} ({stageCounts[s.id] ?? 0})
              </option>
            ))}
          </select>
        </label>
        {mobileCards.length === 0 && <p className="rounded-xl border border-dashed border-line p-4 text-sm text-muted">No leads in {STAGE_LABEL[mobileStage]}.</p>}
        {mobileCards.map((c) => (
          <DraggableCard key={c.id} card={c} tz={tz} readOnly={readOnly} moveSelect={moveSelect(c)} />
        ))}
      </div>

      {/* Desktop: one column per stage. */}
      <div className="hidden gap-3 overflow-x-auto pb-3 md:flex" data-testid="pipeline-board">
        {STAGES.map((s) => {
          const inCol = cards.filter((c) => c.display_stage === s.id);
          return (
            <Column key={s.id} id={s.id} label={s.label} hint={s.hint} computed={s.computed} count={stageCounts[s.id] ?? 0} shown={inCol.length}>
              {inCol.length === 0 && <p className="px-1 py-4 text-center text-xs text-muted">No leads</p>}
              {inCol.map((c) => (
                <DraggableCard key={c.id} card={c} tz={tz} readOnly={readOnly} moveSelect={moveSelect(c)} />
              ))}
            </Column>
          );
        })}
      </div>

      <DragOverlay>
        {active ? (
          <div className="w-72 rounded-xl border border-brand-blue bg-white p-3 shadow-lg">
            <CardBody card={active} tz={tz} readOnly />
          </div>
        ) : null}
      </DragOverlay>

      {moving && (
        <MoveDialog
          card={moving.card}
          stage={moving.stage}
          dispositions={dispositions}
          onClose={() => setMoving(null)}
          onMoved={() => {
            setMoving(null);
            router.refresh();
          }}
        />
      )}
    </DndContext>
  );
}
