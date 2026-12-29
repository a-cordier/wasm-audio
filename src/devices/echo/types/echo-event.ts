/** Controller → UI mirror events (the panel subscribes, state stays owned). */
export enum EchoEvent {
  DELAY = "echo:delay",
  /** The blend section changed (detail: the section), or the device moved
   * between its SEND loop and an insert (detail: the section, unchanged). */
  BLEND = "echo:blend",
}
