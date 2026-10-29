"""dbpr licence mirror

Revision ID: 0007
Revises: 0006
Create Date: 2026-10-29 13:40:00.000000
"""
from alembic import op
import sqlalchemy as sa


revision = '0007'
down_revision = '0006'
branch_labels = None
depends_on = None


def upgrade():
    # Florida's public licensee extract, mirrored so a licence can be checked against the state's
    # own record. Public data, rebuilt by the nightly sync: nothing here is ours to lose.
    op.create_table(
        'dbpr_licenses',
        sa.Column('number', sa.String(length=32), nullable=False),
        sa.Column('class_code', sa.String(length=8), nullable=False),
        sa.Column('licensee_name', sa.String(length=200), nullable=False),
        sa.Column('dba_name', sa.String(length=200), nullable=False),
        sa.Column('county', sa.String(length=4), nullable=False),
        sa.Column('status_primary', sa.String(length=2), nullable=False),
        sa.Column('status_secondary', sa.String(length=2), nullable=False),
        sa.Column('expires_on', sa.Date(), nullable=True),
        sa.PrimaryKeyConstraint('number'),
    )
    op.create_index(op.f('ix_dbpr_licenses_class_code'), 'dbpr_licenses', ['class_code'], unique=False)

    op.create_table(
        'dbpr_sync',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('ran_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('ok', sa.Boolean(), nullable=False),
        sa.Column('rows', sa.Integer(), nullable=False),
        sa.Column('note', sa.String(length=500), nullable=False),
        sa.PrimaryKeyConstraint('id'),
    )


def downgrade():
    op.drop_table('dbpr_sync')
    op.drop_index(op.f('ix_dbpr_licenses_class_code'), table_name='dbpr_licenses')
    op.drop_table('dbpr_licenses')
