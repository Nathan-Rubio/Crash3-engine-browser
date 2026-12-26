// Recovers the two jump tables inside gool_interpret (800201DC) that Ghidra treated as calls.
// Both belong to GOOL opcode 0x1C: sub-op 10 (table 800107A0, 10 entries) and sub-op 12
// (table 800107C8, 12 entries), indexed by the signed 5-bit immediate (bits 15-19).
// For each table it: types the entries as pointers, adds COMPUTED_JUMP references from the jr,
// disassembles the targets, labels them, fixes the function body and writes a decompiler
// switch override. Safe to run more than once.
//@category Crash
import java.util.ArrayList;

import ghidra.app.cmd.function.CreateFunctionCmd;
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.data.PointerDataType;
import ghidra.program.model.listing.Function;
import ghidra.program.model.pcode.JumpTable;
import ghidra.program.model.symbol.RefType;
import ghidra.program.model.symbol.SourceType;
import ghidra.program.model.symbol.Symbol;

public class FixGoolJumpTables extends GhidraScript {

	// Shared "fetch next instruction" label at the top of the interpreter loop.
	private static final long FETCH = 0x80020218L;

	private void fix(long jrAddr, long tableAddr, int count, String prefix) throws Exception {
		Address jr = toAddr(jrAddr);
		Address table = toAddr(tableAddr);
		Function func = getFunctionContaining(jr);
		if (func == null) {
			throw new IllegalStateException("No function contains " + jr);
		}

		clearListing(table, table.add(count * 4L - 1));
		ArrayList<Address> dests = new ArrayList<>();
		for (int i = 0; i < count; i++) {
			Address entry = table.add(i * 4L);
			createData(entry, PointerDataType.dataType);
			Address dest = toAddr(getInt(entry) & 0xFFFFFFFFL);
			dests.add(dest);
			if (getInstructionAt(dest) == null) {
				disassemble(dest);
			}
			currentProgram.getReferenceManager().addMemoryReference(jr, dest, RefType.COMPUTED_JUMP,
				SourceType.USER_DEFINED, 0);
			if (dest.getOffset() != FETCH) {
				String name = prefix + "_" + i;
				boolean exists = false;
				for (Symbol s : getSymbols(name, null)) {
					exists |= s.getAddress().equals(dest);
				}
				if (!exists) {
					createLabel(dest, name, false);
				}
			}
		}
		Symbol tsym = getSymbolAt(table);
		if (tsym == null || !tsym.getName().equals(prefix + "_table")) {
			createLabel(table, prefix + "_table", true);
		}

		CreateFunctionCmd.fixupFunctionBody(currentProgram, func, monitor);
		new JumpTable(jr, dests, true, 0).writeOverride(func);
		println(String.format("%s: %d targets from jr at %s", prefix, count, jr));
	}

	@Override
	public void run() throws Exception {
		fix(0x800222ECL, 0x800107A0L, 10, "gool_op1C_s10");
		fix(0x8002265CL, 0x800107C8L, 12, "gool_op1C_s12");
		println("Done. Re-open gool_interpret in the decompiler to see the new switches.");
	}
}
