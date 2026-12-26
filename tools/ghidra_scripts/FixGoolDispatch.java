// Crash 3 (SCUS_942.44): makes Ghidra follow the GOOL interpreter's opcode dispatch.
// The interpreter fetches an instruction and jumps (`jr a3` at 80038EA4) through the opcode table (8005D120), indexed
// by `ins >> 24`. The table has 0x52 handlers (opcodes 0x00-0x51; Crash 2's had 0x4F). This script adds a computed-jump
// reference from the `jr` to every handler, labels them gool_op_XX, disassembles them, rebuilds the function body and
// writes a decompiler switch override, so the decompiler shows one interpreter with a switch on the opcode. Safe to run
// more than once. Run from the Script Manager (or headless as a post-script). Args (optional): table, count, jr address.
// Crash 2's (SCUS_941.54): 8005C514 4F 8003A090.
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

public class FixGoolDispatch extends GhidraScript {
  public void run() throws Exception {
    String[] args = getScriptArgs();
    if (args.length == 0 && !currentProgram.getName().equals("SCUS_942.44"))
      throw new IllegalStateException("The built-in addresses are for SCUS_942.44, but the open program is " + currentProgram.getName());
    long table = args.length > 0 ? Long.parseLong(args[0], 16) : 0x8005D120L;
    int count = args.length > 1 ? Integer.parseInt(args[1], 16) : 0x52;
    Address jr = toAddr(args.length > 2 ? Long.parseLong(args[2], 16) : 0x80038EA4L);
    Function interp = getFunctionContaining(jr);
    if (interp == null) throw new IllegalStateException("No function contains " + jr);
    clearListing(toAddr(table), toAddr(table + 4L * count - 1));
    ArrayList<Address> dests = new ArrayList<>();
    int added = 0;
    for (int op = 0; op < count; op++) {
      Address slot = toAddr(table + 4L * op);
      createData(slot, PointerDataType.dataType);
      long value = getInt(slot) & 0xFFFFFFFFL;
      Address target = toAddr(value);
      if (value < 0x80010000L || value >= 0x8005F800L || (value & 3) != 0) {
        println(String.format("opcode %02X: %08X is not code, skipped", op, value));
        continue;
      }
      dests.add(target);
      if (getInstructionAt(target) == null) disassemble(target);
      String name = String.format("gool_op_%02X", op);
      boolean exists = false;
      for (Symbol sym : getSymbols(name, null)) exists |= sym.getAddress().equals(target);
      if (!exists) createLabel(target, name, false, SourceType.USER_DEFINED);
      currentProgram.getReferenceManager().addMemoryReference(jr, target, RefType.COMPUTED_JUMP, SourceType.USER_DEFINED, 0);
      added++;
    }
    CreateFunctionCmd.fixupFunctionBody(currentProgram, interp, monitor);
    new JumpTable(jr, dests, true, 0).writeOverride(interp);
    CreateFunctionCmd.fixupFunctionBody(currentProgram, interp, monitor);
    println("FixGoolDispatch: " + added + " opcode handlers referenced from " + jr +
      ", " + interp.getName() + " body now " + interp.getBody().getNumAddresses() + " bytes");
  }
}
