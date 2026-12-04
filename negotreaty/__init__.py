"""协商条约（Negotiated Treaty）引擎。

纯标准库实现：条约共同承诺门控、资源约束履行、交易环最小环核对、
多方同时清算与拆约返还、第三方抵押物撤回、缺货原子失败、
相邻生效期限与提前解约时点裁决、履约记录、保存恢复与独立复算。
"""

__version__ = "1.0.0"

from .engine import Session, run_spec
from .scenarios import build_canonical_specs

__all__ = ["Session", "run_spec", "build_canonical_specs", "__version__"]
