import importlib.util
import dis
from pathlib import Path


spec = importlib.util.spec_from_file_location('frozen_patch', Path(__file__).parents[1] / 'tools/patch-frozen-overlay-backend.py')
patch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(patch)


def function(source):
    return next(value for value in compile(source, 'fixture.py', 'exec').co_consts if hasattr(value, 'co_code'))


def alternate_call(code):
    instructions = list(dis.get_instructions(code))
    content = bytearray(code.co_code)
    for left, right in zip(instructions, instructions[1:]):
        if left.opname == 'LOAD_GLOBAL' and right.opname == 'LOAD_ATTR':
            content[left.offset + 1] ^= 1
            content[right.offset + 1] ^= 1
            return code.replace(co_code=bytes(content))
    raise AssertionError('fixture没有属性调用')


def test_known_module_call_null_placement_is_equivalent():
    baseline = function('async def handler():\n return await asyncio.to_thread(len, [1])\n')
    frozen = alternate_call(baseline)
    assert patch.shape(frozen) != patch.shape(baseline)
    assert patch.equivalent_call_conventions(frozen, baseline)


def test_real_code_or_exception_changes_still_reject():
    baseline = function('def handler():\n return os.remove("first")\n')
    changed = function('def handler():\n return os.remove("second")\n')
    assert not patch.equivalent_call_conventions(alternate_call(baseline), changed)
    assert not patch.equivalent_call_conventions(baseline.replace(co_exceptiontable=b'\x00'), baseline)


def test_unknown_globals_and_star_calls_are_not_relaxed():
    foreign = function('def handler():\n return foreign.method(1)\n')
    assert not patch.equivalent_call_conventions(alternate_call(foreign), foreign)
    starred = function('def handler(args):\n return os.remove(*args)\n')
    assert not patch.equivalent_call_conventions(alternate_call(starred), starred)
