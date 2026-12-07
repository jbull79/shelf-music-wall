import { useRef, useState, type JSX, type PointerEvent } from "react";
import type { PlayerState } from "./api.js";
import { moveFor, queueRows } from "./queueRows.js";
import type { RemoteApi } from "./remoteApi.js";
import type { Act } from "./RemoteApp.js";

/**
 * Up next. Rows after the current track have a drag handle; dropping sends one move carrying
 * the workId the user saw, so a queue changed by someone else gets a 409, not a wrong move.
 * Pointer events rather than HTML drag-and-drop, which iOS Safari does not do for touch.
 */
export function QueueScreen(props: { player: PlayerState; api: RemoteApi; act: Act }): JSX.Element {
  const { api, act } = props;
  const rows = queueRows(props.player);
  const list = useRef<HTMLUListElement>(null);
  const [drag, setDrag] = useState<{ from: number; over: number } | null>(null);

  const rowAt = (clientY: number): number => {
    const items = Array.from(list.current?.children ?? []);
    const i = items.findIndex((el) => clientY < el.getBoundingClientRect().bottom);
    return i === -1 ? items.length - 1 : i;
  };

  const down = (i: number) => (e: PointerEvent<HTMLButtonElement>): void => {
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ from: i, over: i });
  };
  const moveTo = (e: PointerEvent<HTMLButtonElement>): void => {
    if (drag) setDrag({ ...drag, over: rowAt(e.clientY) });
  };
  const up = (): void => {
    if (!drag) return;
    const m = moveFor(rows, drag.from, drag.over);
    setDrag(null);
    if (m) void act(api.move(m.from, m.to, m.workId));
  };

  if (rows.length === 0) return <p className="r-loading">Nothing queued.</p>;

  return (
    <ul className="r-list" ref={list} data-testid="remote-queue">
      {rows.map((r, i) => (
        <li key={`${r.position}:${r.entry.workId}`} data-testid="remote-queue-row"
            className={`r-row${drag?.over === i && drag.from !== i ? " dragging" : ""}`}>
          {r.current ? <span className="r-handle" aria-hidden>▶</span> : (
            <button type="button" className="r-handle" aria-label={`Move ${r.entry.title}`}
                    onPointerDown={down(i)} onPointerMove={moveTo} onPointerUp={up} onPointerCancel={() => setDrag(null)}>≡</button>
          )}
          <span className="r-main">{r.entry.title}<small>{r.entry.artist}</small></span>
          <span className="r-acts">
            <button type="button" aria-label={`Remove ${r.entry.title}`} data-testid="remote-queue-remove"
                    onClick={() => void act(api.remove(r.position, r.entry.workId), "Removed from the queue")}>✕</button>
          </span>
        </li>
      ))}
    </ul>
  );
}
