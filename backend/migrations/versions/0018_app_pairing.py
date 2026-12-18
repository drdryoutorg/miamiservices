"""app pairing codes

Revision ID: 0018
Revises: 0017
Create Date: 2026-12-18 05:40:00.000000
"""
from alembic import op
import sqlalchemy as sa


revision = '0018'
down_revision = '0017'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('technicians', sa.Column('pairing_code', sa.String(length=16), nullable=True))
    op.add_column('technicians', sa.Column('pairing_expires_at', sa.DateTime(timezone=True), nullable=True))
    # Unique so two technicians can never hold the same code, and indexed because the pairing
    # endpoint looks a code up on every attempt.
    op.create_index(op.f('ix_technicians_pairing_code'), 'technicians', ['pairing_code'], unique=True)


def downgrade():
    op.drop_index(op.f('ix_technicians_pairing_code'), table_name='technicians')
    op.drop_column('technicians', 'pairing_expires_at')
    op.drop_column('technicians', 'pairing_code')
