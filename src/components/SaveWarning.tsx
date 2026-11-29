import { useSyncExternalStore } from "react";
import { Link } from "react-router-dom";
import { flushPendingWrites, getSaveFailed, subscribeSaveStatus } from "@/lib/persistStorage";

export function SaveWarning() {
  const failed = useSyncExternalStore(subscribeSaveStatus, getSaveFailed);
  if (!failed) return null;
  return (
    <div
      role="alert"
      className="fixed bottom-4 left-1/2 z-50 w-[min(90vw,560px)] -translate-x-1/2 rounded-2xl border border-warn/40 bg-surface p-4 shadow-xl"
    >
      <p className="text-sm font-medium text-warn">Your latest changes couldn’t be saved.</p>
      <p className="mt-1 text-sm text-ink-2">Keep Forge open and export a backup to protect your work.</p>
      <div className="mt-3 flex gap-2">
        <button className="btn-outline" onClick={flushPendingWrites}>
          Retry save
        </button>
        <Link to="/settings?tab=data" className="btn-primary">
          Back up my work
        </Link>
      </div>
    </div>
  );
}
