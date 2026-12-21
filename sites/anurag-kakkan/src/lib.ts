import raw from "./data/spec.json";

export type Project = {
  title: string;
  description: string;
  link?: string;
  image?: string;
  tags?: string[];
};

export type Spec = {
  slug: string;
  name: string;
  role: string;
  tagline?: string;
  bio: string;
  avatarUrl?: string;
  projects: Project[];
  skills: string[];
  contact: { email: string; github?: string; linkedin?: string; website?: string };
  theme: "light" | "dark" | "ocean";
  requests?: string[];
};

export const spec = raw as unknown as Spec;

/** Join a path to the configured base URL. */
export function url(path = ""): string {
  const base = import.meta.env.BASE_URL.replace(/\/$/, "");
  const clean = path.replace(/^\//, "");
  return `${base}/${clean}`;
}
