// The sidebar's team block, always visible under the task groups (prototype.html teamSide()): the team's name with
// a Board toggle, a row for decisions waiting on you, one row per lane with its state and model, and Add lane.
// With no team yet it offers to set one up. Every value is read from the engine snapshot; nothing is made up.
import { UnstyledButton } from '@mantine/core';
import { Plus } from 'lucide-react';
import type { Team } from '../../lib/teams-api';
import { StateSymbol } from './frame-parts';
import { envLabel, LANE_SYMBOL, laneDisplayState, laneModelName, STATE_LABEL } from './team-model';
import classes from './frame.module.css';

export function SideTeam({ team, decisions, onBoard, selectedLaneId, onToggleBoard, onOpenNeeds, onOpenLane, onAddLane, onNewTeam, addingLane = false, addLaneError }: {
  team: Team | null;
  /** Decisions waiting on you across the shown team (the same count the bell uses). */
  decisions: number;
  onBoard: boolean;
  selectedLaneId: string | null;
  onToggleBoard: () => void;
  onOpenNeeds: () => void;
  onOpenLane: (laneId: string) => void;
  onAddLane: () => void;
  onNewTeam: () => void;
  addingLane?: boolean;
  addLaneError?: string | null;
}) {
  if (!team) {
    return (
      <section className={classes.group} aria-labelledby="c-side-team">
        <h2 id="c-side-team" className={classes.groupLabel}><span>Team</span></h2>
        <UnstyledButton className={classes.task} onClick={onNewTeam}>
          <span className={classes.taskTitle}><Plus size={13} aria-hidden="true" className={classes.rowIcon} />Set up a manager and lanes</span>
          <span className={classes.taskNote}><span className={classes.taskNoteText}>several Pi sessions working in parallel</span></span>
        </UnstyledButton>
      </section>
    );
  }
  return (
    <section className={classes.group} aria-labelledby="c-side-team">
      <h2 id="c-side-team" className={classes.groupLabel}>
        <span className={classes.groupName}>Team · {team.name}</span>
        {/* One toggle that shows when pressed (sweep B14: "Open board" and "Close board" swapped in the same spot). */}
        <UnstyledButton className={classes.groupLink} aria-label="Team board" aria-pressed={onBoard} onClick={onToggleBoard}>Board</UnstyledButton>
      </h2>
      {decisions > 0 && (
        <UnstyledButton className={classes.task} onClick={onOpenNeeds}>
          <span className={classes.taskTitle}><StateSymbol state="needs" />{decisions} waiting in Needs you</span>
          <span className={classes.taskNote}><span className={classes.taskNoteText}>merges, live writes, plans</span></span>
        </UnstyledButton>
      )}
      {team.lanes.map((l) => {
        const shown = laneDisplayState(l, team);
        return (
          <UnstyledButton key={l.id} data-lane={l.id} className={classes.task} aria-current={onBoard && selectedLaneId === l.id ? 'true' : undefined}
            aria-label={`${l.name}, ${STATE_LABEL[shown]}: open its settings`} onClick={() => onOpenLane(l.id)}>
            <span className={classes.taskTitle}>
              <StateSymbol state={LANE_SYMBOL[shown]} /><span className={classes.taskNoteText}>{l.name}</span>
              <span className={classes.laneState} data-state={shown}>{STATE_LABEL[shown]}</span>
            </span>
            <span className={classes.taskNote}><span className={classes.taskNoteText}>{laneModelName(l)} · {envLabel(l)}</span></span>
          </UnstyledButton>
        );
      })}
      <UnstyledButton className={`${classes.task} ${classes.addRow}`} onClick={onAddLane} disabled={addingLane} aria-busy={addingLane}>
        <span className={classes.taskTitle}><Plus size={16} aria-hidden="true" className={classes.rowIcon} />{addingLane ? 'Adding lane…' : 'Add lane'}</span>
      </UnstyledButton>
      {addLaneError && <p className="c-chan-err" role="alert">{addLaneError}</p>}
    </section>
  );
}
