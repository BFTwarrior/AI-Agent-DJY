import { render } from "./cursor.js";

export function createPointerExpression(pointerId, state) {
  return "(" + render.toString() + ")(" + JSON.stringify({id:pointerId, state}) + ")";
}
