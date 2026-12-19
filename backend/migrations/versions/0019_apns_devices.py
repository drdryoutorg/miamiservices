"""apns devices

One iPhone running the technician app, and the token Apple gave it. Separate from
push_subscriptions because an APNs device is an opaque token sent to over HTTP/2, while a Web
Push subscription is an endpoint plus two encryption keys sent to by a different library -- and
one technician may have one of each at the same time.

Revision ID: 0019
Revises: 0018
Create Date: 2026-12-20 00:10:00.000000
"""
from alembic import op
import sqlalchemy as sa


revision = '0019'
down_revision = '0018'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        'apns_devices',
        sa.Column('id', sa.Integer(), nullable=False),
        # Unique: a phone that re-registers the same token must update its row rather than
        # collect a second one, or every job alert arrives twice.
        sa.Column('device_token', sa.String(length=200), nullable=False),
        sa.Column('technician_id', sa.Integer(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('last_seen_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('last_sent_at', sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(['technician_id'], ['technicians.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('device_token'),
    )
    op.create_index(op.f('ix_apns_devices_technician_id'), 'apns_devices', ['technician_id'])


def downgrade():
    op.drop_index(op.f('ix_apns_devices_technician_id'), table_name='apns_devices')
    op.drop_table('apns_devices')
