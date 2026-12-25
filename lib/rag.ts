import knowledge from "@/data/knowledge.json";
import stories from "@/data/stories.json";
import persona from "@/data/companion-persona.json";

// Each line in both views has the same note ID. The short index leaves room
// for dialogue on models with smaller context windows.
const notes = [
  ...knowledge.filter(note => note.id !== "fun-facts-collection").map(note => ({
    title: note.title + " | " + note.tags.join(", "), text: note.content,
  })),
  ...stories.map(story => ({ title: story.text, text: story.text })),
  ...persona.map(note => ({
    title: note.category + " | " + note.kind + " | " + note.question + " " + note.text.slice(0, 160),
    text: [note.kind, note.question, note.text].join(" | "),
  })),
];
export const publicProfile = notes.map(note => note.text.replace(/\s+/g, " ")).join("\n");
export const profileIndex = notes.map(note => note.title.replace(/\s+/g, " ")).join("\n");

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
