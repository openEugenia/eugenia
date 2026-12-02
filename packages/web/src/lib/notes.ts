/**
 * A quick note (§8.4) written in the input of a card of the graph, without an AI to answer it:
 * kept at once, about the page of that card, where it then appears (under the page, in the graph
 * and in the discussions); saved to the repository with the other discussions.
 */
import { newMessage } from "@openeugenia/core";
import { newConversation, saveMessages } from "./conversation.ts";

/**
 * Saves a note about a page, as a conversation of one message (saved to the repository with the
 * other discussions); returns its path.
 */
export async function saveNote(about: string, text: string): Promise<string> {
  const note = text.trim();
  const saved = await saveMessages(
    { path: null, doc: newConversation(note, { about, kind: "note" }) },
    [newMessage("user", note)],
  );
  return saved.path;
}
