/** The word on each wire that is off its pin, over the drawing of the wires. */
import React from 'react';
import { useTranslation } from 'react-i18next';
import { useSimulatorStore } from '../../store/useSimulatorStore';
import { looseWireTagAt } from './looseWire';

export const LooseWireTags: React.FC = () => {
  const { t } = useTranslation();
  const looseWires = useSimulatorStore((s) => s.looseWires);
  return (
    <>
      {looseWires.map((wire) => {
        const at = looseWireTagAt(wire);
        return (
          <span key={wire.id} className="wire-loose-tag" style={{ left: at.x, top: at.y }}>
            {t('editor.canvas.wire.loose', 'Loose')}
          </span>
        );
      })}
    </>
  );
};
