export function createStarter(options: {
  name: string;
  slug: string;
  platforms?: string[];
  features?: string[];
}): Record<string, string>;
