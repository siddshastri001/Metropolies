/** Shape of the public schema; mirrors supabase/migrations. */
interface CitySaveInsert {
  name: string;
  city_name: string;
  mode: string;
  population?: number;
  funds?: number | null;
  data: string;
}

export type Database = {
  __InternalSupabase: { PostgrestVersion: '17.2' };
  public: {
    Tables: {
      city_saves: {
        Row: {
          id: string; user_id: string; name: string; city_name: string; mode: string; population: number;
          funds: number | null; data: string; size_bytes: number | null; created_at: string; updated_at: string;
        };
        Insert: { [K in keyof CitySaveInsert]: CitySaveInsert[K] };
        Update: { [K in keyof CitySaveInsert]?: CitySaveInsert[K] };
        Relationships: [];
      };
      profiles: {
        Row: { id: string; display_name: string; created_at: string; updated_at: string };
        Insert: { id: string; display_name: string };
        Update: { display_name?: string };
        Relationships: [];
      };
    };
    Views: { [_ in never]: never };
    Functions: { [_ in never]: never };
    Enums: { [_ in never]: never };
    CompositeTypes: { [_ in never]: never };
  };
};
