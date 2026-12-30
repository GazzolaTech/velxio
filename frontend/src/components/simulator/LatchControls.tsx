/**
 * The body of the motorized latch's panel: the bolt to move by hand, what the
 * latch is doing right now, and the faults that can be put on it while it runs.
 *
 * It sends its controls (position, jam, the limit switches' faults) as every
 * other panel does, but shows what the running latch reports instead of the
 * last value sent: the motor moves the bolt too, and so does the MCP.
 */
import React, { useEffect, useId, useReducer, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  LATCH_JAMS,
  LATCH_LIMIT_FAULTS,
  controlLabel,
  optionLabel,
  type SensorControlDef,
  type SliderControl,
} from '../../simulation/sensorControlConfig';
import { dispatchSensorUpdate, getLastSensorValues } from '../../simulation/SensorUpdateRegistry';
import { DropdownSelect } from '../ui/DropdownSelect';
import {
  LatchWatcher,
  isForcing,
  latchStateKey,
  restingLatch,
} from '../velxio-components/latchView';

interface LatchControlsProps {
  componentId: string;
  initialPosition: unknown;
  def: SensorControlDef;
}

export const LatchControls: React.FC<LatchControlsProps> = ({
  componentId,
  initialPosition,
  def,
}) => {
  const { t } = useTranslation();
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const [watcher] = useState(() => new LatchWatcher(componentId, refresh));
  useEffect(() => {
    watcher.start();
    return () => watcher.stop();
  }, [watcher]);
  const ids = useId();

  // Until the latch reports, what was last sent to it.
  const sent = getLastSensorValues(componentId);
  const view = watcher.view ?? {
    ...restingLatch(sent?.position ?? initialPosition),
    jam: LATCH_JAMS[Number(sent?.jam ?? 0)] ?? 'none',
    jamAt: Number(sent?.jamAt ?? 50),
    limitOpenFault: LATCH_LIMIT_FAULTS[Number(sent?.limitOpenFault ?? 0)] ?? 'none',
    limitLockedFault: LATCH_LIMIT_FAULTS[Number(sent?.limitLockedFault ?? 0)] ?? 'none',
  };

  const send = (values: Record<string, number>) => {
    dispatchSensorUpdate(componentId, values);
    refresh();
  };
  const slider = (key: string) =>
    def.controls.find((c): c is SliderControl => c.type === 'slider' && c.key === key)!;

  const range = (key: 'position' | 'jamAt', value: number, disabled = false, hintId?: string) => {
    const ctrl = slider(key);
    return (
      <div className="sensor-control-row">
        <label className="sensor-control-label-wide" htmlFor={`${ids}-${key}`}>
          {controlLabel(t, ctrl)}
        </label>
        <input
          id={`${ids}-${key}`}
          type="range"
          className="sensor-slider"
          min={ctrl.min}
          max={ctrl.max}
          step={ctrl.step}
          value={Math.round(value)}
          disabled={disabled}
          aria-describedby={hintId}
          onChange={(e) => send({ [key]: parseFloat(e.target.value) })}
        />
        <span className="sensor-value-display">{`${Math.round(value)} ${ctrl.unit}`}</span>
      </div>
    );
  };
  const reading = (label: string, value: string, warn = false) => (
    <div className="sensor-control-row">
      <span className="sensor-control-label-wide">{label}</span>
      <span className={`sensor-value-display sensor-reading${warn ? ' sensor-warning' : ''}`}>
        {value}
      </span>
    </div>
  );
  const pressed = (on: boolean) =>
    on ? `● ${t('editor.latch.pressed')}` : `○ ${t('editor.latch.released')}`;

  /** A fault's choice, by the number its control sends; 0 is no fault. */
  const fault = (key: 'jam' | 'limitOpenFault' | 'limitLockedFault', value: number) => {
    const ctrl = slider(key);
    return (
      <div className="sensor-control-row">
        <label
          className={`sensor-control-label-wide${value === 0 ? '' : ' sensor-warning'}`}
          htmlFor={`${ids}-${key}`}
        >
          {controlLabel(t, ctrl)}
        </label>
        <DropdownSelect
          id={`${ids}-${key}`}
          className="sensor-select"
          value={value}
          onValueChange={(next) => send({ [key]: Number(next) })}
        >
          {Object.keys(ctrl.options ?? {}).map((option) => (
            <option key={option} value={option}>
              {optionLabel(t, ctrl, Number(option))}
            </option>
          ))}
        </DropdownSelect>
      </div>
    );
  };

  return (
    <>
      {range('position', view.position, view.powered, `${ids}-hint`)}
      <p className="sensor-hint" id={`${ids}-hint`}>
        {t(view.powered ? 'editor.latch.motorOnHint' : 'editor.latch.positionHint')}
      </p>
      {reading(t('editor.latch.state'), t(`editor.latch.${latchStateKey(view, watcher.movedByHand)}`))}
      {reading(t('editor.latch.current'), `${Math.round(view.currentMa)} mA`, isForcing(view))}
      {reading(t('editor.latch.limitOpen'), pressed(view.limitOpen))}
      {reading(t('editor.latch.limitLocked'), pressed(view.limitLocked))}

      <div className="sensor-section-label">{t('editor.latch.faults')}</div>
      {fault('jam', LATCH_JAMS.indexOf(view.jam))}
      {view.jam === 'stuck' && range('jamAt', view.jamAt)}
      {fault('limitOpenFault', LATCH_LIMIT_FAULTS.indexOf(view.limitOpenFault))}
      {fault('limitLockedFault', LATCH_LIMIT_FAULTS.indexOf(view.limitLockedFault))}
      <button
        className="sensor-trigger-button"
        onClick={() => send({ jam: 0, limitOpenFault: 0, limitLockedFault: 0 })}
      >
        {t('editor.latch.clearFaults')}
      </button>
    </>
  );
};
