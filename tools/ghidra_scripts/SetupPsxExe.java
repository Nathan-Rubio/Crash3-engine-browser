// Headless pre-script for a PS-X EXE imported as Raw Binary at (load address - 0x800): adds the rest of the 2 MB RAM
// as an uninitialised "bss" block, sets gp over the whole program and marks the entry point.
// Args: <gp hex> <entry hex>. Example (Crash 2, SCUS_941.54): 8005F17C 80049B2C
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.*;
import ghidra.program.model.lang.Register;
import ghidra.program.model.mem.*;
import ghidra.program.model.symbol.SourceType;
import java.math.BigInteger;

public class SetupPsxExe extends GhidraScript {
  public void run() throws Exception {
    String[] args = getScriptArgs();
    long gp = Long.parseLong(args[0].replace("0x", ""), 16);
    Address entry = toAddr(Long.parseLong(args[1].replace("0x", ""), 16));
    Memory mem = currentProgram.getMemory();
    // The header block (first 0x800 bytes) is not RAM content; leave it, it is harmless and keeps file offsets simple.
    Address end = mem.getMaxAddress().add(1);
    Address ramEnd = toAddr(0x80200000L);
    if (end.compareTo(ramEnd) < 0 && mem.getBlock("bss") == null) {
      MemoryBlock b = mem.createUninitializedBlock("bss", end, ramEnd.subtract(end), false);
      b.setRead(true); b.setWrite(true); b.setExecute(false);
      println("bss block " + end + " length 0x" + Long.toHexString(ramEnd.subtract(end)));
    }
    for (MemoryBlock b : mem.getBlocks()) { b.setRead(true); b.setWrite(true); }
    Register gpReg = currentProgram.getRegister("gp");
    currentProgram.getProgramContext().setValue(gpReg, mem.getMinAddress(), ramEnd.subtract(1), BigInteger.valueOf(gp));
    println("gp = 0x" + Long.toHexString(gp));
    currentProgram.getSymbolTable().addExternalEntryPoint(entry);
    createLabel(entry, "entry", true, SourceType.USER_DEFINED);
    disassemble(entry);
    createFunction(entry, "entry");
  }
}
