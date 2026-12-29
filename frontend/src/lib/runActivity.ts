/**
 * runActivity — what the toolbar's Compile and Run have under way.
 *
 * Both are long chains of awaits (circuit check, chip builds, board builds,
 * firmware loads) and two things can overtake them:
 *  - the workspace is replaced: what is left belongs to a project that is no
 *    longer on screen, and a board of the new one often has the same id. It
 *    must touch nothing any more, not even the console;
 *  - Stop is pressed: a build may finish and be kept, but it must not start
 *    anything.
 *
 * It also tells automationCommands that the toolbar is still at work in the
 * steps that show nowhere else, such as the chip builds before a board's.
 */

import { useProjectStore } from '../store/useProjectStore';

export interface RunActivity {
  /** useProjectStore.workspaceVersion when it began. */
  readonly workspace: number;
  stopped: boolean;
}

/** `stopped`: a build goes on after a Stop, and nothing starts when it ends. */
export type RunActivityState = 'idle' | 'active' | 'stopped';

const activities = new Set<RunActivity>();

/** The workspace was replaced since: leave everything alone. */
export const isAbandoned = (activity: RunActivity): boolean =>
  activity.workspace !== useProjectStore.getState().workspaceVersion;

/** Whether it may still start a board or the solver. */
export const mayStart = (activity: RunActivity): boolean =>
  !activity.stopped && !isAbandoned(activity);

export async function trackRunActivity<T>(work: (activity: RunActivity) => Promise<T>): Promise<T> {
  const activity: RunActivity = {
    workspace: useProjectStore.getState().workspaceVersion,
    stopped: false,
  };
  activities.add(activity);
  try {
    return await work(activity);
  } finally {
    activities.delete(activity);
  }
}

/** Stop was pressed. */
export function stopRunActivities(): void {
  for (const activity of activities) activity.stopped = true;
}

export function runActivityState(): RunActivityState {
  const current = [...activities].filter((a) => !isAbandoned(a));
  if (current.length === 0) return 'idle';
  return current.some((a) => !a.stopped) ? 'active' : 'stopped';
}
