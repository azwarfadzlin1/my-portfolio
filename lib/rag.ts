import knowledge from "@/data/knowledge.json";
import stories from "@/data/stories.json";
import persona from "@/data/companion-persona.json";

// Each line in both views has the same note ID. The short index leaves room
// for dialogue on models with smaller context windows.
const notes = [
  ...knowledge.filter(note => note.id !== "fun-facts-collection").map(note => ({
    id: note.id, lore: false, title: note.title + " | " + note.tags.join(", "), text: note.content,
  })),
  ...stories.map((story, i) => ({ id: "story-" + i, lore: false, title: [story.topic, story.text].join(" "), text: story.text })),
  ...persona.map((note, i) => ({
    id: "persona-" + i, lore: note.kind === "Portfolio lore",
    title: note.category + " | " + note.kind + " | " + note.question + " " + note.text.slice(0, 160),
    text: [note.kind, note.question, note.text].join(" | "),
  })),
];
export const profileAnchorIndex = notes.map(note => note.title).join("\n");

export function searchableNotes(allowLore: boolean) {
  const available = allowLore ? notes : notes.filter(note => !note.lore);
  const lines = available.map(note => note.text.replace(/\s+/g, " "));
  return {
    profile: lines.join("\n"),
    index: available.map(note => note.title.replace(/\s+/g, " ")).join("\n"),
    ids: new Map(lines.map((line, i) => [line, available[i].id])),
  };
}

// Project cards are presentation metadata only. They never select a reply.
export function projectSources(reply: string) {
  return knowledge
    .filter(note => note.title.startsWith("Project — "))
    .map(({ id, title, section }) => ({
      id, title, section,
      position: reply.toLowerCase().indexOf(title.slice("Project — ".length).split(" ")[0].toLowerCase()),
    }))
    .filter(item => item.position >= 0)
    .sort((a, b) => a.position - b.position)
    .map(({ id, title, section }) => ({ id, title, section }));
}
