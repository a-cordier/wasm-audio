/** Controller → UI mirror events (the panel subscribes, state stays owned). */
export enum ChorusEvent {
  MOD = "chorus:mod",
  /** The blend section changed (detail: the section), or the device moved
   * between its SEND loop and an insert (detail: the section, unchanged). */
  BLEND = "chorus:blend",
}
