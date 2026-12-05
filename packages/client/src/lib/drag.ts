import { KeyboardSensor, PointerActivationConstraints, PointerSensor } from '@dnd-kit/dom'

/**
 * Sensors for anything dragged by a control that is also clicked. dnd-kit
 * starts a mouse drag on a handle at once, which swallows the handle's own
 * click and double-click, so a drag here only starts once the pointer moves.
 */
export const DRAG_SENSORS = [
  PointerSensor.configure({
    activationConstraints: (event) =>
      event.pointerType === 'touch'
        ? [new PointerActivationConstraints.Delay({ value: 250, tolerance: 5 })]
        : [new PointerActivationConstraints.Distance({ value: 5 })],
  }),
  KeyboardSensor,
]
