"""demo technician and demo jobs

An App Store reviewer opens the technician app to one screen: "Enter your setup code." Real
codes are single-use and expire in fifteen minutes, so a code written into review notes is
dead long before anyone reads it. These two flags carve out one standing exception.

`technicians.demo` marks the one technician a reviewer may be. `jobs.demo` marks the invented
work seeded for them, so it can be kept off the dispatch board and out of the business signals
without reasoning about who each job belongs to.

Revision ID: 0020
Revises: 0019
Create Date: 2026-12-20 10:30:00.000000
"""
from alembic import op
import sqlalchemy as sa


revision = '0020'
down_revision = '0019'
branch_labels = None
depends_on = None


def upgrade():
    # server_default on both, so existing rows are false rather than NULL. A NULL here would be
    # read as "unknown" by the filters that hide demo rows, and the safe default has to be
    # "this is real work" -- a real job hidden from the board is worse than a fake one shown.
    op.add_column('technicians',
                  sa.Column('demo', sa.Boolean(), nullable=False, server_default='false'))
    op.add_column('jobs',
                  sa.Column('demo', sa.Boolean(), nullable=False, server_default='false'))
    op.create_index(op.f('ix_jobs_demo'), 'jobs', ['demo'])


def downgrade():
    op.drop_index(op.f('ix_jobs_demo'), table_name='jobs')
    op.drop_column('jobs', 'demo')
    op.drop_column('technicians', 'demo')
