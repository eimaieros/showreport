/** The colours of the page, for what is drawn on a canvas. They are defined once, in style.css. */

export interface Ink {
  ground: string;
  raised: string;
  edge: string;
  activity: string;
  picked: string;
  text: string;
  dim: string;
  trouble: string;
  lamp: string;
  senders: string[];
  font: string;
}

let ink: Ink | null = null;

export function readInk(): Ink {
  if (ink) return ink;
  const style = getComputedStyle(document.documentElement);
  const get = (name: string) => style.getPropertyValue(`--${name}`).trim();
  ink = {
    ground: get('ground'),
    raised: get('raised'),
    edge: get('edge'),
    activity: get('activity'),
    picked: get('picked'),
    text: get('text'),
    dim: get('dim'),
    trouble: get('trouble'),
    lamp: get('lamp'),
    senders: [get('sender-1'), get('sender-2'), get('sender-3')],
    font: getComputedStyle(document.body).fontFamily,
  };
  return ink;
}

/** A sender keeps its colour whoever else is there. After the third they all look the same, and have names. */
export const senderInk = (i: number): string => readInk().senders[i] ?? readInk().dim;
