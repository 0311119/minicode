import artwork from "./goal-source-artwork.json";
import { createSourceIconFactory } from "../lib/source-icon";

const sourceIcon = createSourceIconFactory(artwork);

export const GoalLoadingIcon = sourceIcon(["JJW2"]);
export const GoalRevertIcon = sourceIcon(["IJRm"]);
