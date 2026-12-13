"""Keep tests fast and offline: never load or download neural models."""

import os

os.environ.setdefault("MT_PROVIDER", "off")
