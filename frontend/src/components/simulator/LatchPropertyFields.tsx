/**
 * The motorized latch's fields in the property dialog. They are its own because
 * three of them move together (latchMotor.ts) and the travel time, stored in
 * milliseconds, is edited in seconds.
 */
import React from 'react';
import { useTranslation } from 'react-i18next';
import { useSimulatorStore } from '../../store/useSimulatorStore';
import type { SensorProjectField } from '../../simulation/sensorControlConfig';
import { DropdownSelect } from '../ui/DropdownSelect';
import { SensorProjectFields } from './SensorProjectFields';
import { changeLatchMotor, latchMotorLimits, readLatchMotor, type LatchMotor } from './latchMotor';

/** In the order they are shown; `scale` is stored units per shown unit. */
const FIELDS: { key: keyof LatchMotor; labelKey: string; step: number; scale: number }[] = [
  { key: 'ratedVoltage', labelKey: 'ratedVoltage', step: 0.5, scale: 1 },
  { key: 'resistance', labelKey: 'resistance', step: 0.01, scale: 1 },
  { key: 'runCurrentMa', labelKey: 'runCurrent', step: 10, scale: 1 },
  { key: 'stallCurrentMa', labelKey: 'stallCurrent', step: 10, scale: 1 },
  { key: 'travelMs', labelKey: 'travel', step: 0.1, scale: 1000 },
];

/** Writes the values and records them as one step to undo. */
function writeProperties(componentId: string, values: Record<string, unknown>): void {
  const properties = () =>
    useSimulatorStore.getState().components.find((c) => c.id === componentId)?.properties;
  const before = properties();
  if (!before) return;
  const write = (to: Record<string, unknown>) => {
    const now = properties();
    if (!now) return;
    useSimulatorStore.getState().updateComponent(componentId, { properties: { ...now, ...to } });
  };
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, before[key]]));
  useSimulatorStore.getState().pushCommand({
    description: 'Change motorized latch',
    execute: () => write(values),
    undo: () => write(previous),
  });
}

interface LatchPropertyFieldsProps {
  componentId: string;
  properties: Record<string, unknown>;
  readOnly: boolean;
}

export const LatchPropertyFields: React.FC<LatchPropertyFieldsProps> = ({
  componentId,
  properties,
  readOnly,
}) => {
  const { t } = useTranslation();
  const motor = readLatchMotor(properties);
  const limits = latchMotorLimits(motor);
  const modeId = `pid-latch-mode-${componentId}`;

  const fields = FIELDS.map(
    ({ key, labelKey, step, scale }): SensorProjectField => ({
      key,
      property: key,
      label: t(`editor.latch.${labelKey}`),
      min: limits[key].min / scale,
      max: limits[key].max / scale,
      step,
      unit: '',
      defaultValue: motor[key] / scale,
      value: motor[key] / scale,
      // A number alone, with no range next to it.
      log: true,
      input: { kind: 'range' },
    }),
  );

  return (
    <>
      <div className="pid-row">
        <label className="pid-row-label" htmlFor={modeId}>
          {t('editor.latch.mode')}
        </label>
        <DropdownSelect
          id={modeId}
          className="pid-select"
          value={properties.mode === 'pulse' ? 'pulse' : 'two-way'}
          disabled={readOnly}
          onValueChange={(mode) => writeProperties(componentId, { mode })}
        >
          <option value="two-way">{t('editor.latch.modeTwoWay')}</option>
          <option value="pulse">{t('editor.latch.modePulse')}</option>
        </DropdownSelect>
      </div>
      <SensorProjectFields
        fields={fields}
        disabled={readOnly}
        onChange={(field, stored) => {
          const { key, scale } = FIELDS.find((f) => f.key === field.key)!;
          // Rounded: 0.7 s is 700 ms, not 700.0000000001.
          const value = scale === 1 ? Number(stored) : Math.round(Number(stored) * scale);
          writeProperties(componentId, { ...changeLatchMotor(motor, key, value) });
        }}
      />
    </>
  );
};
