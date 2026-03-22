const { Web3 } = require('web3');

async function main() {
  const rpc = process.env.RPC_URL || 'http://127.0.0.1:8545';
  const web3 = new Web3(rpc);

  const blockNumber = await web3.eth.getBlockNumber();
  console.log('latest block =', blockNumber.toString());
}

main().catch((err) => {
  console.error('verify error:', err);
  process.exit(1);
});