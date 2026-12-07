package db

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// ReadSpotifyGuestDetails returns public catalog data independent of the active Spotify account.
func (d *DB) ReadSpotifyGuestDetails(ctx context.Context, kind, id string) ([]byte, time.Time, error) {
	var payload []byte
	var refreshAfter int64
	err := d.conn.QueryRowContext(ctx, `SELECT payload, refresh_after FROM spotify_guest_details WHERE kind = ? AND spotify_id = ?`, kind, id).Scan(&payload, &refreshAfter)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, time.Time{}, nil
	}
	return payload, time.UnixMilli(refreshAfter), err
}

func (d *DB) WriteSpotifyGuestDetails(ctx context.Context, kind, id string, payload []byte, retrievedAt, refreshAfter time.Time, complete bool) error {
	_, err := d.execSQLiteWrite(ctx, `INSERT INTO spotify_guest_details (kind, spotify_id, payload, retrieved_at, refresh_after)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(kind, spotify_id) DO UPDATE SET payload = excluded.payload, retrieved_at = excluded.retrieved_at, refresh_after = excluded.refresh_after
		WHERE ? AND excluded.retrieved_at >= spotify_guest_details.retrieved_at`, kind, id, payload, retrievedAt.UnixMilli(), refreshAfter.UnixMilli(), complete)
	return err
}
