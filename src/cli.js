const path = require('path');
const { generateDocumentation } = require('./index');
const packageJson = require('../package.json');

const printHelp = () => {
  console.log(`bruno-to-html v${packageJson.version}

用法:
  bruno-to-html <bruno-collection-dir> <output-dir>

示例:
  bruno-to-html ./bruno ./doc
`);
};

const run = () => {
  const args = process.argv.slice(2);

  if (args.includes('--help') || args.includes('-h')) {
    printHelp();
    return;
  }

  if (args.includes('--version') || args.includes('-v')) {
    console.log(packageJson.version);
    return;
  }

  if (args.length < 2) {
    printHelp();
    process.exitCode = 1;
    return;
  }

  const [inputPath, outputDir] = args;

  try {
    const result = generateDocumentation(path.resolve(inputPath), path.resolve(outputDir));
    console.log(`已生成 ${result.requestCount} 个请求的文档`);
    console.log(result.outputFilePath);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
};

module.exports = {
  run
};
