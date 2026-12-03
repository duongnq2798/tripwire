/**
 * Shared story components (plain-language layer). All take AlertFacts from src/lib/facts.ts; every number they
 * show opens its receipt. Server components, except RelativeTimeText (client, used inside RelativeTime).
 */
export { BigNumber } from "./big-number";
export { FactChips } from "./fact-chips";
export { MoneyLeftBar } from "./money-left-bar";
export { RelativeTime } from "./relative-time";
export { StoryStrip, coinName } from "./story-strip";
export { NotProof, WhatThisMeans } from "./what-this-means";
