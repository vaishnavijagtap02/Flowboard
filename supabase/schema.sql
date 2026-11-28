-- Flowboard Supabase Production Schema
-- Run this in the Supabase SQL Editor to initialize all tables, indexes, and RLS policies.

-- 1. Projects Table
CREATE TABLE IF NOT EXISTS projects (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  description   TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. Boards Table
CREATE TABLE IF NOT EXISTS boards (
  id            TEXT PRIMARY KEY,
  user_id       UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  project_id    UUID REFERENCES projects(id) ON DELETE CASCADE,
  name          TEXT NOT NULL DEFAULT 'Main Board',
  description   TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Ensure user_id exists if upgrading an existing deployment
ALTER TABLE boards ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE;

-- 3. Versioned Board States Table (Event Sourcing / Snapshot History)
CREATE TABLE IF NOT EXISTS board_states (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id      TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  version       INTEGER NOT NULL DEFAULT 1,
  canvas_data   JSONB NOT NULL,
  chat_data     JSONB,
  summary       TEXT,
  is_active     BOOLEAN NOT NULL DEFAULT true,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (board_id, version)
);

-- 4. Generated Artifacts Table
CREATE TABLE IF NOT EXISTS artifacts (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  board_id      TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  type          TEXT NOT NULL,
  filename      TEXT NOT NULL,
  language      TEXT NOT NULL,
  content       TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Indexes for high-throughput queries and concurrency safety
CREATE INDEX IF NOT EXISTS idx_boards_user ON boards(user_id);
CREATE INDEX IF NOT EXISTS idx_board_states_active ON board_states(board_id) WHERE is_active = true;
CREATE UNIQUE INDEX IF NOT EXISTS idx_board_states_single_active ON board_states(board_id) WHERE is_active = true;
CREATE INDEX IF NOT EXISTS idx_board_states_version ON board_states(board_id, version DESC);
CREATE INDEX IF NOT EXISTS idx_artifacts_board ON artifacts(board_id);

-- Atomic Board State Save RPC (prevents concurrent save race conditions)
CREATE OR REPLACE FUNCTION public.save_board_state_atomic(
  p_board_id TEXT,
  p_user_id UUID,
  p_name TEXT,
  p_canvas_data JSONB,
  p_chat_data JSONB DEFAULT NULL,
  p_summary TEXT DEFAULT NULL
)
RETURNS TABLE(version INTEGER, snapshot_id UUID)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_owner UUID;
  v_next_version INTEGER;
  v_snapshot_id UUID := gen_random_uuid();
  v_now TIMESTAMPTZ := now();
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHORIZED' USING ERRCODE = '42501';
  END IF;
  IF auth.uid() IS NOT NULL AND p_user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  SELECT user_id INTO v_owner FROM boards WHERE id = p_board_id FOR UPDATE;
  IF FOUND THEN
    IF v_owner IS DISTINCT FROM p_user_id THEN
      RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE = '42501';
    END IF;
    UPDATE boards SET name = p_name, updated_at = v_now WHERE id = p_board_id;
  ELSE
    INSERT INTO boards (id, user_id, name, created_at, updated_at)
    VALUES (p_board_id, p_user_id, p_name, v_now, v_now);
  END IF;

  SELECT COALESCE(MAX(bs.version), 0) + 1
  INTO v_next_version
  FROM board_states bs
  WHERE bs.board_id = p_board_id;

  UPDATE board_states SET is_active = false WHERE board_id = p_board_id AND is_active = true;

  INSERT INTO board_states (id, board_id, version, canvas_data, chat_data, summary, is_active, created_at)
  VALUES (
    v_snapshot_id,
    p_board_id,
    v_next_version,
    p_canvas_data,
    p_chat_data,
    COALESCE(p_summary, 'Saved revision v' || v_next_version),
    true,
    v_now
  );

  RETURN QUERY SELECT v_next_version, v_snapshot_id;
END;
$$;

-- Row Level Security (RLS)
ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE boards ENABLE ROW LEVEL SECURITY;
ALTER TABLE board_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE artifacts ENABLE ROW LEVEL SECURITY;

-- Owner-scoped RLS policies (BUG-01 fix: never expose boards to unauthenticated or other users)
DROP POLICY IF EXISTS "Allow public read/write for boards" ON boards;
DROP POLICY IF EXISTS "Allow public read/write for board states" ON board_states;
DROP POLICY IF EXISTS "Allow public read/write for artifacts" ON artifacts;

CREATE POLICY "Users manage own projects"
  ON projects FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users manage own boards"
  ON boards FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users manage states of own boards"
  ON board_states FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM boards b
      WHERE b.id = board_states.board_id AND b.user_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM boards b
      WHERE b.id = board_states.board_id AND b.user_id = auth.uid()
    )
  );

CREATE POLICY "Users manage artifacts of own boards"
  ON artifacts FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM boards b
      WHERE b.id = artifacts.board_id AND b.user_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM boards b
      WHERE b.id = artifacts.board_id AND b.user_id = auth.uid()
    )
  );

-- 5. Automatic RLS Event Trigger
-- Automatically enables Row Level Security on any new table created in the public schema
CREATE OR REPLACE FUNCTION public.enable_rls_on_new_tables()
RETURNS event_trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  rec RECORD;
BEGIN
  FOR rec IN 
    SELECT * 
    FROM pg_event_trigger_ddl_commands() 
    WHERE command_tag = 'CREATE TABLE' 
      AND schema_name = 'public'
      AND NOT in_extension
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY;', rec.object_identity);
  END LOOP;
END;
$$;

DROP EVENT TRIGGER IF EXISTS trg_enable_rls_on_new_tables;

CREATE EVENT TRIGGER trg_enable_rls_on_new_tables
ON ddl_command_end
WHEN TAG IN ('CREATE TABLE')
EXECUTE FUNCTION public.enable_rls_on_new_tables();
