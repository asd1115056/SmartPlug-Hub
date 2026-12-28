"""Backfill a stable palette index for each existing group."""

from alembic import op
import sqlalchemy as sa

revision = "0003"
down_revision = "0002"


def upgrade() -> None:
    op.add_column("device", sa.Column("group_color", sa.Integer(), nullable=True))
    op.execute("""
        WITH colors AS (
            SELECT group_name, (dense_rank() OVER (ORDER BY group_name) - 1) % 12 AS slot
            FROM device WHERE group_name IS NOT NULL AND group_name != ''
        )
        UPDATE device SET group_color = (
            SELECT slot FROM colors WHERE colors.group_name = device.group_name
        )
    """)


def downgrade() -> None:
    with op.batch_alter_table("device") as batch:
        batch.drop_column("group_color")
