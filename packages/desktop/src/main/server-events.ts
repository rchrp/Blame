// How the workspace and preview services tell every client what happens:
// a project setup's output, a service's log stream, a project's creation, a
// preview's state that changed. In the app, a client is a window and the
// app sends each event to all of them, as before; a headless Blame server
// sends it to the clients attached to it. Until a sink is set, events go
// nowhere.

export type ClientEventSink = (channel: string, payload: unknown) => void;

let sink: ClientEventSink = () => undefined;

export function setClientEventSink(next: ClientEventSink) {
  sink = next;
}

/** Sends one event to every client, on the channel the windows listen to. */
export function sendToClients(channel: string, payload: unknown) {
  sink(channel, payload);
}
