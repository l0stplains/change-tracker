"""Create tracker schema"""

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = '0001'
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    json_document = sa.JSON().with_variant(postgresql.JSONB(), 'postgresql')
    op.create_table('users',
        sa.Column('email', sa.String(length=320), nullable=False),
        sa.Column('password_hash', sa.Text(), nullable=False),
        sa.Column('notification_settings', json_document, nullable=False,
                  server_default='{"email_enabled":false,"webhook_url":null}'),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('email')
    )
    op.create_table('context_profiles',
        sa.Column('user_id', sa.Uuid(), nullable=False),
        sa.Column('name', sa.String(length=120), nullable=False),
        sa.Column('summary', sa.Text(), server_default='', nullable=False),
        sa.Column('extracted_text', sa.Text(), nullable=True),
        sa.Column('cv_filename', sa.String(length=255), nullable=True),
        sa.Column('cv_sha256', sa.CHAR(length=64), nullable=True),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('user_id', 'name')
    )
    op.create_table('monitors',
        sa.Column('user_id', sa.Uuid(), nullable=False),
        sa.Column('context_profile_id', sa.Uuid(), nullable=True),
        sa.Column('url', sa.Text(), nullable=False),
        sa.Column('display_name', sa.String(length=160), nullable=False),
        sa.Column('preference_prompt', sa.Text(), nullable=False),
        sa.Column('interval_minutes', sa.Integer(), nullable=False),
        sa.Column('fetch_mode', sa.String(length=10), server_default='auto', nullable=False),
        sa.Column('css_selector', sa.Text(), nullable=True),
        sa.Column('is_active', sa.Boolean(), server_default=sa.true(), nullable=False),
        sa.Column('next_check_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('last_checked_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('lock_token', sa.Uuid(), nullable=True),
        sa.Column('locked_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('consecutive_failures', sa.Integer(), server_default=sa.text('0'), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.CheckConstraint("fetch_mode IN ('auto','http','browser')"),
        sa.CheckConstraint('interval_minutes IN (15,60,360,1440)'),
        sa.ForeignKeyConstraint(['context_profile_id'], ['context_profiles.id'], ondelete='SET NULL'),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id')
    )
    op.create_index('monitors_due_idx', 'monitors', ['next_check_at'], unique=False, postgresql_where=sa.text('is_active'), sqlite_where=sa.text('is_active'))
    op.create_index('monitors_lock_idx', 'monitors', ['locked_at'], unique=False, postgresql_where=sa.text('lock_token IS NOT NULL'), sqlite_where=sa.text('lock_token IS NOT NULL'))
    op.create_table('snapshots',
        sa.Column('monitor_id', sa.Uuid(), nullable=False),
        sa.Column('version', sa.Integer(), nullable=False),
        sa.Column('content', sa.Text(), nullable=False),
        sa.Column('content_sha256', sa.CHAR(length=64), nullable=False),
        sa.Column('fetched_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.ForeignKeyConstraint(['monitor_id'], ['monitors.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('monitor_id', 'version')
    )
    op.create_index('snapshots_monitor_time_idx', 'snapshots', ['monitor_id', sa.literal_column('fetched_at DESC')], unique=False)
    op.create_table('change_events',
        sa.Column('monitor_id', sa.Uuid(), nullable=False),
        sa.Column('old_snapshot_id', sa.Uuid(), nullable=True),
        sa.Column('new_snapshot_id', sa.Uuid(), nullable=False),
        sa.Column('verdict', sa.String(length=20), nullable=True),
        sa.Column('relevance_score', sa.REAL(), nullable=True),
        sa.Column('headline', sa.String(length=240), nullable=True),
        sa.Column('summary', sa.Text(), nullable=True),
        sa.Column('reasoning', sa.Text(), nullable=True),
        sa.Column('supporting_quotes', json_document, server_default=sa.text("'[]'"), nullable=False),
        sa.Column('diff_unified', sa.Text(), nullable=False),
        sa.Column('llm_status', sa.String(length=10), nullable=False),
        sa.Column('llm_error', sa.Text(), nullable=True),
        sa.Column('is_read', sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.CheckConstraint("llm_status IN ('pending','succeeded','failed')"),
        sa.CheckConstraint("verdict IN ('priority','low_relevance','info')"),
        sa.CheckConstraint('relevance_score BETWEEN 0 AND 1'),
        sa.ForeignKeyConstraint(['monitor_id'], ['monitors.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['new_snapshot_id'], ['snapshots.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['old_snapshot_id'], ['snapshots.id'], ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id')
    )
    op.create_index('changes_monitor_time_idx', 'change_events', ['monitor_id', sa.text('created_at DESC')])
    op.create_index('changes_unread_idx', 'change_events', [sa.text('created_at DESC')],
                    postgresql_where=sa.text('NOT is_read'), sqlite_where=sa.text('NOT is_read'))
    op.create_table('check_runs',
        sa.Column('monitor_id', sa.Uuid(), nullable=False),
        sa.Column('status', sa.String(length=20), nullable=False),
        sa.Column('started_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('finished_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('error_code', sa.String(length=80), nullable=True),
        sa.Column('error_message', sa.Text(), nullable=True),
        sa.Column('http_status', sa.Integer(), nullable=True),
        sa.Column('snapshot_id', sa.Uuid(), nullable=True),
        sa.Column('change_event_id', sa.Uuid(), nullable=True),
        sa.Column('triggered_by', sa.String(length=12), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.CheckConstraint("status IN ('queued','running','unchanged','baseline','changed','failed')"),
        sa.CheckConstraint("triggered_by IN ('schedule','manual','retry')"),
        sa.ForeignKeyConstraint(['change_event_id'], ['change_events.id'], ondelete='SET NULL'),
        sa.ForeignKeyConstraint(['monitor_id'], ['monitors.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['snapshot_id'], ['snapshots.id'], ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id')
    )
    op.create_index('runs_active_idx', 'check_runs', ['status', 'created_at'], unique=False, postgresql_where=sa.text("status IN ('queued','running')"), sqlite_where=sa.text("status IN ('queued','running')"))
    op.create_index('runs_monitor_time_idx', 'check_runs', ['monitor_id', sa.text('created_at DESC')])
    op.create_table('notifications',
        sa.Column('user_id', sa.Uuid(), nullable=False),
        sa.Column('change_event_id', sa.Uuid(), nullable=False),
        sa.Column('channel', sa.String(length=12), nullable=False),
        sa.Column('status', sa.String(length=12), nullable=False),
        sa.Column('is_read', sa.Boolean(), server_default=sa.false(), nullable=False),
        sa.Column('error', sa.Text(), nullable=True),
        sa.Column('sent_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.CheckConstraint("channel IN ('in_app','email','webhook')"),
        sa.CheckConstraint("status IN ('pending','sent','failed')"),
        sa.ForeignKeyConstraint(['change_event_id'], ['change_events.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('change_event_id', 'channel')
    )
    op.create_index('notifications_user_time_idx', 'notifications', ['user_id', sa.text('created_at DESC')])
    op.create_index('notifications_unread_idx', 'notifications', ['user_id'], unique=False, postgresql_where=sa.text('NOT is_read'), sqlite_where=sa.text('NOT is_read'))


def downgrade() -> None:
    op.drop_table('notifications')
    op.drop_table('check_runs')
    op.drop_table('change_events')
    op.drop_table('snapshots')
    op.drop_table('monitors')
    op.drop_table('context_profiles')
    op.drop_table('users')
