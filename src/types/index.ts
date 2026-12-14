export type CourtId = 'court-1' | 'court-2' | 'court-3' | 'court-4';

export interface Court {
  id: CourtId;
  name: string;
  shortLabel: string;
  description: string;
  imagePlaceholderId: string;
  imageCustomUrl?: string;
}

export type Theme = 'light' | 'dark';

