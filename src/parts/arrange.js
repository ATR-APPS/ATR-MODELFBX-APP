import { SLOTS, applyPlaces, describeSlot, isLeft, readDesign, sameHands } from './display.js';
import { renderDisplays } from '../viewer/display-stage.js';

// Claude decides how the item is held and shown, looking at the same pictures as the person

const MAX_CUBES = 300;

const parseAnswer = (text) => JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));

// ask: (body, parse) => answer, already parsed. onStage: 'placing' or 'placeReview'.
// Returns { display, error }: with an error, the review failed but the first answer can be used
export async function arrangeDisplay({ group, model, kind, display, notes, claude, review, ask, onStage, signal }) {
  const cubes = readDesign(model);
  const low = [0, 1, 2].map((k) => Math.min(...cubes.map(({ from }) => from[k])));
  const high = [0, 1, 2].map((k) => Math.max(...cubes.map(({ to }) => to[k])));
  const center = low.map((v, k) => (v + high[k]) / 2);
  // The biggest cubes are enough to understand a very detailed model
  const volume = ({ from, to }) => from.reduce((total, v, k) => total * (to[k] - v + 0.5), 1);
  const shown = cubes.length > MAX_CUBES ? [...cubes].sort((a, b) => volume(b) - volume(a)).slice(0, MAX_CUBES) : cubes;

  const request = (current, extra) => ask({
    task: 'display',
    model: claude,
    kind,
    name: model.name,
    box: { from: low, to: high },
    cubes: shown,
    notes,
    display: Object.fromEntries(SLOTS
      .filter((slot) => !isLeft(slot) || !sameHands(current, slot.split('_')[0]))
      .map((slot) => [slot, describeSlot(current, slot, center)])),
    render: renderDisplays(group, current),
    ...extra,
  }, (text) => applyPlaces(current, parseAnswer(text), center));

  onStage('placing');
  const first = await request(display);
  if (!review) return { display: first };
  onStage('placeReview');
  try {
    return { display: await request(first, { review: true }) };
  } catch (error) {
    if (signal.aborted) throw error;
    return { display: first, error };
  }
}
